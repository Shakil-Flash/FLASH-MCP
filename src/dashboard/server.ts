import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { DEFAULT_CONFIG } from '../config/defaults.js';
import type { FlashConfigPatch } from '../config/schema.js';
import { compileMacroToPlaywright } from '../macro/codegen.js';
import type { MacroStep } from '../macro/schema.js';
import type { FlashRuntime } from '../mcp/runtime.js';
import { readRecentAuditEntries } from '../security/audit-log.js';
import { FLASH_MCP_VERSION } from '../version.js';
import { DASHBOARD_HTML } from './html.js';

export function buildDashboardState(runtime: FlashRuntime): Record<string, unknown> {
  const activeTab = runtime.tabs.getActiveTabIfExists();
  const oopifCount = activeTab ? activeTab.childSessions.size : 0;
  return {
    version: FLASH_MCP_VERSION,
    connected: runtime.browser.isConnected,
    profile: runtime.config.performance.profile,
    toolPreset: runtime.config.tools.preset,
    activeTabId: activeTab?.id ?? null,
    activeUrl: activeTab?.url ?? 'about:blank',
    oopifCount,
    tabs: activeTab
      ? [{ id: activeTab.id, url: activeTab.url, title: activeTab.title, emulation: activeTab.emulation }]
      : [],
    telemetry: runtime.getTelemetrySummary(),
    network: activeTab ? activeTab.networkEntries.slice(-80) : [],
    wsFrames: activeTab ? activeTab.wsFrames.slice(-60) : [],
    sseEvents: activeTab ? activeTab.sseEvents.slice(-60) : [],
    console: activeTab ? activeTab.consoleEntries.slice(-60) : [],
    macros: runtime.macros.list(),
    plugins: runtime.plugins.listPlugins(),
    originRules: runtime.config.originRules,
    emergencyStop: runtime.emergencyStop,
    watchCount: runtime.watches.list().length,
    config: runtime.config,
  };
}

/**
 * Handles `/dashboard`, `/dashboard/api/*`, and `/dashboard/stream` (SSE live
 * telemetry + optional CDP screencast frames + full live customization API).
 */
export async function handleDashboardRequest(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  reqUrl: URL,
  runtime: FlashRuntime,
): Promise<boolean> {
  const p = reqUrl.pathname;
  if (!p.startsWith('/dashboard')) return false;

  const sendJson = (code: number, payload: unknown) => {
    res.writeHead(code, { 'content-type': 'application/json' });
    res.end(JSON.stringify(payload));
  };

  if (p === '/dashboard' || p === '/dashboard/') {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(DASHBOARD_HTML);
    return true;
  }

  if (p === '/dashboard/api/state') {
    sendJson(200, buildDashboardState(runtime));
    return true;
  }

  if (p === '/dashboard/api/config' && req.method === 'GET') {
    sendJson(200, {
      ok: true,
      config: runtime.config,
      persistedConfig: runtime.persistedConfig,
      envKeys: runtime.envKeys,
      overrideKeys: runtime.overrideKeys,
      defaults: DEFAULT_CONFIG,
      configPath: runtime.getConfigFilePath(),
      extensionPath: path.resolve(path.dirname(runtime.getConfigFilePath()), 'extension'),
      plugins: runtime.plugins.listPlugins(),
    });
    return true;
  }

  if (p === '/dashboard/api/config' && req.method === 'POST') {
    try {
      const body = (await readJson(req)) as { patch?: FlashConfigPatch };
      const patch = body.patch ?? (body as FlashConfigPatch);
      const updated = await runtime.updateConfig(patch);
      sendJson(200, { ok: true, config: updated });
    } catch (err) {
      sendJson(400, { ok: false, error: (err as Error).message });
    }
    return true;
  }

  if (p === '/dashboard/api/config/save' && req.method === 'POST') {
    try {
      const body = (await readJson(req)) as { configPath?: string; patch?: FlashConfigPatch };
      const targetPath = path.resolve(body.configPath || runtime.getConfigFilePath());
      await runtime.savePersistedConfig(targetPath, body.patch);
      sendJson(200, {
        ok: true,
        savedPath: targetPath,
        config: runtime.config,
        persistedConfig: runtime.persistedConfig,
        envKeys: runtime.envKeys,
        overrideKeys: runtime.overrideKeys,
      });
    } catch (err) {
      sendJson(400, { ok: false, error: (err as Error).message });
    }
    return true;
  }

  if (p === '/dashboard/api/config/reset' && req.method === 'POST') {
    try {
      const updated = await runtime.updateConfig(structuredClone(DEFAULT_CONFIG));
      sendJson(200, { ok: true, config: updated });
    } catch (err) {
      sendJson(400, { ok: false, error: (err as Error).message });
    }
    return true;
  }

  if (p === '/dashboard/api/emulate' && req.method === 'POST') {
    try {
      const body = (await readJson(req)) as {
        clearViewport?: boolean;
        width?: number;
        height?: number;
        deviceScaleFactor?: number;
        mobile?: boolean;
        colorScheme?: 'light' | 'dark' | 'no-preference';
        networkPreset?: 'none' | 'slow-3g' | 'fast-3g' | '4g' | 'offline';
        cpuThrottleRate?: number;
        reducedMotion?: boolean;
      };
      const tab = await runtime.tabs.ensureActiveTab();
      if (body.clearViewport) {
        await tab.session.send('Emulation.clearDeviceMetricsOverride').catch(() => undefined);
        delete tab.emulation.width;
        delete tab.emulation.height;
        delete tab.emulation.deviceScaleFactor;
        delete tab.emulation.mobile;
      }
      await runtime.tabs.applyEmulation(tab, {
        width: body.clearViewport ? undefined : body.width,
        height: body.clearViewport ? undefined : body.height,
        deviceScaleFactor: body.clearViewport ? undefined : body.deviceScaleFactor,
        mobile: body.clearViewport ? undefined : body.mobile,
        colorScheme: body.colorScheme,
        networkPreset: body.networkPreset,
        cpuThrottleRate: body.cpuThrottleRate,
        reducedMotion: body.reducedMotion,
      });
      sendJson(200, { ok: true, emulation: tab.emulation });
    } catch (err) {
      sendJson(400, { ok: false, error: (err as Error).message });
    }
    return true;
  }

  if (p === '/dashboard/api/profiles' && req.method === 'GET') {
    const profilesDir = path.resolve(process.cwd(), 'profiles');
    const profiles: Array<{ name: string; file: string; summary: string }> = [];
    if (fs.existsSync(profilesDir)) {
      for (const f of fs.readdirSync(profilesDir).filter((x) => x.endsWith('.json')).sort()) {
        const name = f.replace(/\.json$/i, '');
        let summary = '';
        try {
          const parsed = JSON.parse(fs.readFileSync(path.join(profilesDir, f), 'utf8')) as {
            performance?: { profile?: string };
            snapshot?: { defaultMode?: string };
            tools?: { preset?: string };
            security?: { readOnly?: boolean };
          };
          summary = [
            parsed.performance?.profile ? `perf=${parsed.performance.profile}` : '',
            parsed.snapshot?.defaultMode ? `snap=${parsed.snapshot.defaultMode}` : '',
            parsed.tools?.preset ? `tools=${parsed.tools.preset}` : '',
            parsed.security?.readOnly ? 'readOnly' : '',
          ]
            .filter(Boolean)
            .join(' · ');
        } catch {
          summary = 'custom profile';
        }
        profiles.push({ name, file: f, summary });
      }
    }
    sendJson(200, { ok: true, profiles });
    return true;
  }

  if (p === '/dashboard/api/profiles/load' && req.method === 'POST') {
    try {
      const body = (await readJson(req)) as { name?: string; save?: boolean };
      const safeName = String(body.name ?? '').replace(/[^a-zA-Z0-9._-]/g, '');
      const profilePath = path.resolve(process.cwd(), 'profiles', `${safeName}.json`);
      if (!safeName || !fs.existsSync(profilePath)) {
        sendJson(404, { ok: false, error: `Profile "${body.name}" not found` });
        return true;
      }
      const patch = JSON.parse(fs.readFileSync(profilePath, 'utf8')) as FlashConfigPatch;
      const updated = await runtime.updateConfig(patch);
      if (body.save) {
        const cfgPath = runtime.getConfigFilePath();
        await runtime.savePersistedConfig(cfgPath, patch);
      }
      sendJson(200, { ok: true, name: safeName, config: updated });
    } catch (err) {
      sendJson(400, { ok: false, error: (err as Error).message });
    }
    return true;
  }

  if (p === '/dashboard/api/plugins/reload' && req.method === 'POST') {
    try {
      const count = await runtime.reloadPlugins();
      sendJson(200, { ok: true, count, plugins: runtime.plugins.listPlugins() });
    } catch (err) {
      sendJson(400, { ok: false, error: (err as Error).message });
    }
    return true;
  }

  if (p === '/dashboard/api/preset' && req.method === 'POST') {
    const body = await readJson(req);
    const preset = (body as { preset?: 'turbo' | 'balanced' | 'faithful' }).preset;
    if (preset && ['turbo', 'balanced', 'faithful'].includes(preset)) {
      await runtime.applyPreset(preset);
    }
    sendJson(200, { ok: true, profile: runtime.config.performance.profile, config: runtime.config });
    return true;
  }

  if (p === '/dashboard/api/stop' && req.method === 'POST') {
    await runtime.stopAll();
    sendJson(200, { ok: true, emergencyStop: true });
    return true;
  }

  if (p === '/dashboard/api/resume' && req.method === 'POST') {
    runtime.resumeAll();
    sendJson(200, { ok: true, emergencyStop: false });
    return true;
  }

  if (p === '/dashboard/api/bridge' && req.method === 'GET') {
    try {
      const res = await fetch('http://127.0.0.1:3849/health', { signal: AbortSignal.timeout(500) });
      const data = await res.json();
      sendJson(200, { ok: true, bridge: data });
    } catch {
      sendJson(200, { ok: true, bridge: { ok: false, extensionConnected: false, extensions: [] } });
    }
    return true;
  }

  if (p === '/dashboard/api/recordings') {
    try {
      const clear = req.method === 'DELETE' || reqUrl.searchParams.get('clear') === '1';
      const url = `http://127.0.0.1:3849/recordings${clear ? '?clear=1' : ''}`;
      const res = await fetch(url, { signal: AbortSignal.timeout(800) });
      const data = await res.json();
      sendJson(200, data);
    } catch {
      sendJson(200, { ok: false, count: 0, steps: [] });
    }
    return true;
  }

  if (p === '/dashboard/api/recordings/save' && req.method === 'POST') {
    try {
      const body = (await readJson(req)) as { name?: string; steps?: MacroStep[] };
      const safeName = String(body.name ?? `recorded-${Date.now()}`).replace(/[^a-zA-Z0-9._-]/g, '-');
      const steps = Array.isArray(body.steps) ? body.steps : [];
      if (steps.length === 0) {
        sendJson(400, { ok: false, error: 'No steps to save' });
        return true;
      }
      const saved = runtime.macros.save({ name: safeName, steps });
      sendJson(200, { ok: true, macro: saved });
    } catch (err) {
      sendJson(400, { ok: false, error: (err as Error).message });
    }
    return true;
  }

  if (p === '/dashboard/api/audit-log' && req.method === 'GET') {
    const limit = Number(reqUrl.searchParams.get('limit') ?? '40');
    sendJson(200, { ok: true, entries: readRecentAuditEntries(limit) });
    return true;
  }

  if (p === '/dashboard/api/playwright') {
    const name = reqUrl.searchParams.get('name');
    let code: string;
    if (name) {
      const macro = runtime.macros.get(name);
      code = macro ? compileMacroToPlaywright(macro.steps, { name: macro.name, variables: macro.variables }) : '// Macro not found';
    } else {
      const steps = runtime.macros
        .getHistory(200)
        .map((h) => h.step)
        .filter((s): s is MacroStep => Boolean(s));
      code = compileMacroToPlaywright(steps, { name: 'flash recorded session' });
    }
    sendJson(200, { code });
    return true;
  }

  if (p === '/dashboard/stream') {
    res.writeHead(200, {
      'content-type': 'text/event-stream',
      'cache-control': 'no-cache',
      connection: 'keep-alive',
    });
    res.write(': connected\n\n');

    const sendEvent = (event: string, data: unknown) => {
      if (res.writableEnded) return;
      res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    };

    sendEvent('state', buildDashboardState(runtime));

    let boundTab: ReturnType<typeof runtime.tabs.getActiveTabIfExists> = null;
    let unsubFrame: (() => void) | undefined;

    const bindScreencast = (tab: ReturnType<typeof runtime.tabs.getActiveTabIfExists>) => {
      if (tab === boundTab) return;
      if (unsubFrame) {
        unsubFrame();
        unsubFrame = undefined;
      }
      if (boundTab && !boundTab.isDisposed) {
        void boundTab.session.send('Page.stopScreencast').catch(() => undefined);
      }
      boundTab = tab;
      if (!tab || tab.isDisposed) return;

      void tab.session
        .send<{ data?: string }>('Page.captureScreenshot', { format: 'jpeg', quality: 60 })
        .then((shot) => {
          if (shot.data) {
            sendEvent('frame', {
              data: shot.data,
              metadata: {
                deviceWidth: tab.emulation.width ?? runtime.config.browser.viewport.width,
                deviceHeight: tab.emulation.height ?? runtime.config.browser.viewport.height,
              },
            });
          }
        })
        .catch(() => undefined);

      unsubFrame = tab.session.on('Page.screencastFrame', (params) => {
        const sessionId = Number(params.sessionId ?? 0);
        void tab.session.send('Page.screencastFrameAck', { sessionId }).catch(() => undefined);
        sendEvent('frame', { data: params.data, metadata: params.metadata });
      });
      void tab.session
        .send('Page.startScreencast', { format: 'jpeg', quality: 55, maxWidth: 1024, maxHeight: 720, everyNthFrame: 2 })
        .catch(() => undefined);
    };

    bindScreencast(runtime.tabs.getActiveTabIfExists());

    const timer = setInterval(() => {
      const current = runtime.tabs.getActiveTabIfExists();
      if (current !== boundTab) bindScreencast(current);
      sendEvent('state', buildDashboardState(runtime));
    }, 1000);

    req.once('close', () => {
      clearInterval(timer);
      bindScreencast(null);
    });
    return true;
  }

  sendJson(404, { error: 'Unknown dashboard endpoint' });
  return true;
}

export async function startStandaloneDashboard(
  runtime: FlashRuntime,
  options: { host?: string; port?: number } = {},
): Promise<{ url: string; port: number; close(): Promise<void> }> {
  const host = options.host ?? '127.0.0.1';
  const port = options.port ?? 3848;
  const server = http.createServer(async (req, res) => {
    const reqUrl = new URL(req.url ?? '/', `http://${req.headers.host ?? `${host}:${port}`}`);
    if (reqUrl.pathname === '/') {
      res.writeHead(302, { location: '/dashboard' });
      res.end();
      return;
    }
    const handled = await handleDashboardRequest(req, res, reqUrl, runtime);
    if (!handled) {
      res.writeHead(404);
      res.end('Not found');
    }
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => resolve());
  });
  const addr = server.address();
  const actualPort = typeof addr === 'object' && addr ? addr.port : port;
  return {
    url: `http://${host}:${actualPort}/dashboard`,
    port: actualPort,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

function readJson(req: http.IncomingMessage): Promise<unknown> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'));
      } catch {
        resolve({});
      }
    });
  });
}
