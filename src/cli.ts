import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { executeAction } from './actions/interact.js';
import { loadConfig, getDefaultDataDir } from './config/loader.js';
import type { FlashConfigPatch, OutputFormat, PerformanceProfile, ToolPreset } from './config/schema.js';
import { ensureExtensionBridgeRunning, startExtensionBridge } from './bridge/server.js';
import { startStandaloneDashboard } from './dashboard/server.js';
import { winInputHelper } from './actions/win-helper.js';
import { discoverBrowsers } from './engine/browser-finder.js';
import { discoverBrowserProfiles } from './engine/profiles.js';
import { listVaultEntries } from './state/vault.js';
import { runMacro } from './macro/runner.js';
import { FlashRuntime } from './mcp/runtime.js';
import { startHttpServer } from './transports/http.js';
import { startStdioServer } from './transports/stdio.js';
import { createLogger } from './utils/logger.js';
import { savingsPercent } from './utils/tokens.js';
import { FLASH_MCP_DISPLAY_NAME, FLASH_MCP_VERSION } from './version.js';

interface ParsedArgs {
  command: string;
  flags: Record<string, string | boolean | string[]>;
}

function parseCliArgs(argv: string[]): ParsedArgs {
  const args = argv.slice(2);
  let command = 'serve';
  let i = 0;
  if (args[0] && !args[0].startsWith('-')) {
    command = args[0];
    i = 1;
  }
  const flags: Record<string, string | boolean | string[]> = {};
  while (i < args.length) {
    const token = args[i];
    if (token.startsWith('--')) {
      const eq = token.indexOf('=');
      let key: string;
      let val: string | boolean;
      if (eq !== -1) {
        key = token.slice(2, eq);
        val = token.slice(eq + 1);
      } else {
        key = token.slice(2);
        const next = args[i + 1];
        if (next && !next.startsWith('-')) {
          val = next;
          i += 1;
        } else {
          val = true;
        }
      }
      if (key in flags) {
        const prev = flags[key];
        flags[key] = Array.isArray(prev) ? [...prev, String(val)] : [String(prev), String(val)];
      } else {
        flags[key] = val;
      }
    } else if (token === '-h') {
      flags.help = true;
    } else if (token === '-v') {
      flags.version = true;
    }
    i += 1;
  }
  return { command, flags };
}

function strFlag(flags: ParsedArgs['flags'], key: string): string | undefined {
  const v = flags[key];
  return typeof v === 'string' ? v : Array.isArray(v) ? v[v.length - 1] : undefined;
}

function listFlag(flags: ParsedArgs['flags'], key: string): string[] | undefined {
  const v = flags[key];
  if (v === undefined) return undefined;
  if (Array.isArray(v)) return v.flatMap((s) => s.split(',').map((x) => x.trim()).filter(Boolean));
  if (typeof v === 'string') return v.split(',').map((x) => x.trim()).filter(Boolean);
  return undefined;
}

function buildOverrides(flags: ParsedArgs['flags']): FlashConfigPatch {
  const overrides: FlashConfigPatch = {};
  if (flags.headless === true) overrides.browser = { ...overrides.browser, headless: true };
  if (flags.headed === true) overrides.browser = { ...overrides.browser, headless: false };
  const cdpUrl = strFlag(flags, 'cdp-url');
  if (cdpUrl) overrides.browser = { ...overrides.browser, mode: 'attach', cdpUrl };
  const port = strFlag(flags, 'port');
  if (port) overrides.browser = { ...overrides.browser, mode: 'attach', debuggingPort: Number(port) };
  const profile = strFlag(flags, 'profile');
  if (profile) overrides.browser = { ...overrides.browser, profile };
  const browserPath = strFlag(flags, 'browser-path');
  if (browserPath) overrides.browser = { ...overrides.browser, executablePath: browserPath };

  const preset = strFlag(flags, 'preset') as PerformanceProfile | undefined;
  if (preset) overrides.performance = { ...overrides.performance, profile: preset };

  const tools = strFlag(flags, 'tools') as ToolPreset | undefined;
  if (tools) overrides.tools = { ...overrides.tools, preset: tools };

  const outputFormat = strFlag(flags, 'output-format') as OutputFormat | undefined;
  if (outputFormat) overrides.snapshot = { ...overrides.snapshot, outputFormat };

  if (flags['read-only'] === true) overrides.security = { ...overrides.security, readOnly: true };
  if (flags['no-eval'] === true) overrides.security = { ...overrides.security, allowEval: false };
  const allowDomains = listFlag(flags, 'allow-domains');
  if (allowDomains) overrides.security = { ...overrides.security, allowDomains };
  const denyDomains = listFlag(flags, 'deny-domains');
  if (denyDomains) overrides.security = { ...overrides.security, denyDomains };

  const transport = strFlag(flags, 'transport') as 'stdio' | 'http' | undefined;
  if (transport) overrides.transport = { ...overrides.transport, type: transport };
  const httpPort = strFlag(flags, 'http-port');
  if (httpPort) overrides.transport = { ...overrides.transport, httpPort: Number(httpPort) };
  const httpHost = strFlag(flags, 'http-host');
  if (httpHost) overrides.transport = { ...overrides.transport, httpHost };
  const httpToken = strFlag(flags, 'http-token');
  if (httpToken) overrides.transport = { ...overrides.transport, httpAuthToken: httpToken };

  const plugins = listFlag(flags, 'plugin');
  if (plugins) overrides.plugins = { ...overrides.plugins, paths: plugins };

  const logLevel = strFlag(flags, 'log-level') as 'debug' | 'info' | 'warn' | 'error' | 'silent' | undefined;
  if (logLevel) overrides.logging = { ...overrides.logging, level: logLevel };
  if (flags['log-json'] === true) overrides.logging = { ...overrides.logging, json: true };

  return overrides;
}

function printHelp(): void {
  process.stderr.write(`${FLASH_MCP_DISPLAY_NAME} v${FLASH_MCP_VERSION}
Ultra-fast, deeply customizable, CDP-first Browser MCP server.

Usage:
  flash-mcp [serve] [options]    Start MCP server (default: stdio)
  flash-mcp bridge [options]     Start Chrome Extension WebSocket bridge (:3849)
  flash-mcp dashboard [options]  Open live screencast & action replay dashboard
  flash-mcp doctor [--probe]     Check browsers, profiles, WinHelper, and config
  flash-mcp pack-ext [out.zip]   Bundle extension/ into a distributable zip
  flash-mcp check-update         Check latest release tag on GitHub
  flash-mcp init [--force]       Create flash-mcp.config.json and print MCP snippet
  flash-mcp bench                Run live local browser latency & token benchmark

Options:
  --config <path>                Explicit config JSON path
  --headless / --headed          Force headless or visible browser window
  --cdp-url <ws://|http://>      Attach to existing browser CDP endpoint
  --port <num>                   Attach to localhost remote debugging port
  --profile <name>               Persistent browser profile name
  --browser-path <path>          Explicit Chrome/Edge/Chromium executable
  --preset <turbo|balanced|faithful>
  --tools <core|standard|full>
  --output-format <compact-text|json|hybrid>
  --transport <stdio|http>
  --http-host <host>             Default: 127.0.0.1
  --http-port <port>             Default: 3847
  --http-token <secret>          Require Bearer token on HTTP transport
  --read-only                    Disable mutating browser actions
  --no-eval                      Disable JS eval
  --allow-domains <csv>          Allowlist domain patterns
  --deny-domains <csv>           Denylist domain patterns
  --plugin <path>                Load ESM plugin (repeatable)
  --watch                        Hot-reload config file on save
  --log-level <debug|info|warn|error|silent>
  --log-json                     Structured JSON logs on stderr
`);
}

async function runDoctor(flags: ParsedArgs['flags']): Promise<void> {
  const loaded = loadConfig({
    configPath: strFlag(flags, 'config'),
    overrides: buildOverrides(flags),
  });
  const { config, sources, envKeys, overrideKeys } = loaded;
  const browsers = discoverBrowsers(config.browser.executablePath);
  const profiles = discoverBrowserProfiles();
  const dataDir = config.plugins.dataDir ?? getDefaultDataDir();

  let bridgeHealth: Record<string, unknown> | null = null;
  try {
    const res = await fetch('http://127.0.0.1:3849/health', { signal: AbortSignal.timeout(500) });
    if (res.ok) bridgeHealth = (await res.json()) as Record<string, unknown>;
  } catch {
    bridgeHealth = { ok: false, note: 'Not running (auto-starts during serve)' };
  }

  let winHelper: Record<string, unknown> | undefined;
  if (process.platform === 'win32' && flags.probe === true) {
    try {
      winHelper = await winInputHelper.call('ping');
    } catch (err) {
      winHelper = { ok: false, error: (err as Error).message };
    }
  }

  const report: Record<string, unknown> = {
    name: FLASH_MCP_DISPLAY_NAME,
    version: FLASH_MCP_VERSION,
    node: process.version,
    platform: `${process.platform}-${process.arch}`,
    configSources: sources,
    envOverrideKeys: envKeys,
    cliOverrideKeys: overrideKeys,
    dataDir,
    profile: config.performance.profile,
    cursorMode: config.performance.cursorMode,
    toolPreset: config.tools.preset,
    transport: config.transport.type,
    browsers,
    profileCount: profiles.length,
    profiles: profiles.map((p) => `${p.browser}: ${p.displayName} (${p.profileDir})`),
    bridgeHealth,
    vaultEntries: listVaultEntries().length,
    ...(winHelper ? { winHelper } : {}),
  };

  if (flags.probe === true && browsers.length > 0) {
    const start = performance.now();
    // Always probe in an isolated headless launch so we never hijack a user's attached tab
    const isolated = loadConfig({
      ignoreFiles: true,
      overrides: { browser: { mode: 'launch', headless: true }, logging: { level: 'silent' } },
    }).config;
    const runtime = new FlashRuntime(isolated, createLogger({ level: 'silent' }));
    try {
      const tab = await runtime.tabs.ensureActiveTab();
      await runtime.navigate(tab, 'data:text/html,<h1>FLASH</h1><button id="b">Go</button>');
      const snap = await runtime.takeSnapshot(tab);
      report.probe = {
        ok: true,
        elapsedMs: Math.round(performance.now() - start),
        browser: runtime.browser.getInfo()?.product,
        nodes: snap.snapshot.nodes.length,
      };
    } catch (err) {
      report.probe = { ok: false, error: (err as Error).message };
    } finally {
      await runtime.shutdown();
    }
  }

  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  if (browsers.length === 0) process.exitCode = 1;
}

function runInit(flags: ParsedArgs['flags']): void {
  const target = path.resolve(process.cwd(), 'flash-mcp.config.json');
  const starter = {
    browser: { headless: true, viewport: { width: 1280, height: 800 } },
    performance: { profile: 'balanced' },
    snapshot: { defaultMode: 'compact', postActionSnapshot: 'diff', outputFormat: 'compact-text' },
    tools: { preset: 'standard' },
    security: {
      readOnly: false,
      allowEval: true,
      allowPrivateNetworks: true,
      allowDomains: [],
      denyDomains: [],
    },
    plugins: { enabled: true, paths: [] },
  };
  if (!fs.existsSync(target) || flags.force === true) {
    fs.writeFileSync(target, JSON.stringify(starter, null, 2), 'utf8');
    process.stdout.write(`Created ${target}\n\n`);
  } else {
    process.stdout.write(`${target} already exists (use --force to overwrite).\n\n`);
  }
  const snippet = {
    mcpServers: {
      'flash-mcp': {
        command: 'node',
        args: [path.resolve(process.cwd(), 'dist', 'cli.js'), 'serve'],
      },
    },
  };
  process.stdout.write(`MCP client config snippet:\n${JSON.stringify(snippet, null, 2)}\n`);
}

async function runBench(): Promise<void> {
  // Spin up a local rich page server for reproducible latency & token-savings benchmarks
  const server = http.createServer((req, res) => {
    if (req.url?.startsWith('/slow.png')) {
      setTimeout(() => {
        res.writeHead(200, { 'content-type': 'image/png' });
        res.end(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64'));
      }, 150);
      return;
    }
    const items = Array.from({ length: 40 }, (_, i) =>
      `<article class="card"><h3>Item #${i + 1}</h3><p>High-performance browser automation benchmark row ${i + 1}.</p><a href="#item-${i + 1}">Inspect ${i + 1}</a></article>`,
    ).join('\n');
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(`<!doctype html><html><head><title>FLASH Bench</title></head><body>
      <header><h1>FLASH MCP Benchmark</h1><nav><a href="#home">Home</a> <a href="#docs">Docs</a></nav></header>
      <main>
        <form id="bench-form">
          <label for="u">User</label><input id="u" type="text" placeholder="username">
          <label for="e">Email</label><input id="e" type="email" placeholder="email">
          <select id="r"><option value="dev">Dev</option><option value="ops">Ops</option></select>
          <input id="ok" type="checkbox">
          <button id="submit" type="button" onclick="document.getElementById('status').textContent='SAVED:' + document.getElementById('u').value">Save</button>
        </form>
        <div id="status">READY</div>
        <img src="/slow.png?1" alt="slow1"><img src="/slow.png?2" alt="slow2">
        <section>${items}</section>
      </main></body></html>`);
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  const baseUrl = `http://127.0.0.1:${port}/`;

  const { config } = loadConfig({ ignoreFiles: true, overrides: { logging: { level: 'silent' }, performance: { profile: 'balanced' } } });
  const runtime = new FlashRuntime(config, createLogger({ level: 'silent' }));

  try {
    const tBoot = performance.now();
    const tab = await runtime.tabs.ensureActiveTab();
    const browserLaunchMs = Math.round((performance.now() - tBoot) * 10) / 10;

    // 1. Balanced load (loads slow images)
    const tNavBal = performance.now();
    await runtime.navigate(tab, baseUrl, 'load');
    const navBalancedMs = Math.round((performance.now() - tNavBal) * 10) / 10;

    // 2. Turbo load (blocks images/fonts/media/trackers)
    await runtime.applyPreset('turbo');
    const tNavTurbo = performance.now();
    await runtime.navigate(tab, baseUrl, 'load');
    const navTurboMs = Math.round((performance.now() - tNavTurbo) * 10) / 10;

    // 3. Snapshot modes + raw HTML baseline
    const htmlRes = await tab.session.send<{ result: { value: string } }>('Runtime.evaluate', {
      expression: 'document.documentElement.outerHTML',
      returnByValue: true,
    });
    const rawHtmlChars = htmlRes.result.value.length;

    const fullSnap = await runtime.takeSnapshot(tab, { mode: 'full', maxNodes: 1000, maxChars: 100000 });
    const compactSnap = await runtime.takeSnapshot(tab, { mode: 'compact', maxNodes: 1000, maxChars: 100000 });
    const interactiveSnap = await runtime.takeSnapshot(tab, { mode: 'interactive', maxNodes: 1000, maxChars: 100000 });

    // 4. Single action latency
    const tFill = performance.now();
    await executeAction(tab, { action: 'fill', target: '#u', value: 'flash-agent' }, { defaultMode: 'fast', defaultTimeoutMs: 5000, stabilityMs: 0 });
    const fillMs = Math.round((performance.now() - tFill) * 10) / 10;

    const tClick = performance.now();
    await executeAction(tab, { action: 'click', target: '#submit' }, { defaultMode: 'fast', defaultTimeoutMs: 5000, stabilityMs: 0 });
    const clickMs = Math.round((performance.now() - tClick) * 10) / 10;

    // 5. Incremental diff snapshot after mutation
    const tDiff = performance.now();
    const diffRes = await runtime.takeSnapshot(tab, { mode: 'compact', diff: true });
    const diffMs = Math.round((performance.now() - tDiff) * 10) / 10;

    // 6. 5-step compound macro in 1 call
    const macroRes = await runMacro(
      { tab, config: runtime.config, guard: runtime.guard, navigate: (t, u, w) => runtime.navigate(t, u, w).then(() => {}) },
      [
        { op: 'fill', target: '#u', value: 'turbo-user' },
        { op: 'fill', target: '#e', value: 'turbo@flash.dev' },
        { op: 'select', target: '#r', value: 'ops' },
        { op: 'check', target: '#ok' },
        { op: 'click', target: '#submit' },
        { op: 'assert', assertKind: 'text', target: '#status', expected: 'SAVED:turbo-user' },
      ],
    );

    const summary = {
      browserLaunchMs,
      navigation: {
        balancedLoadMs: navBalancedMs,
        turboLoadMs: navTurboMs,
        turboSpeedup: navTurboMs > 0 ? `${(navBalancedMs / navTurboMs).toFixed(2)}x` : 'n/a',
      },
      snapshots: {
        rawHtmlChars,
        fullChars: fullSnap.snapshot.formatted.length,
        fullMs: fullSnap.snapshot.captureMs,
        compactChars: compactSnap.snapshot.formatted.length,
        compactMs: compactSnap.snapshot.captureMs,
        compactSavingsVsHtml: `${savingsPercent(rawHtmlChars, compactSnap.snapshot.formatted.length)}%`,
        interactiveChars: interactiveSnap.snapshot.formatted.length,
        interactiveMs: interactiveSnap.snapshot.captureMs,
        interactiveSavingsVsHtml: `${savingsPercent(rawHtmlChars, interactiveSnap.snapshot.formatted.length)}%`,
        diffChars: diffRes.diff?.diffChars ?? 0,
        diffMs,
        diffSavingsVsCompact: `${diffRes.diff?.savingsPercent ?? 0}%`,
      },
      actions: {
        fillMs,
        clickMs,
        macro6StepOk: macroRes.ok,
        macro6StepMs: macroRes.durationMs,
      },
    };

    process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);
  } finally {
    await runtime.shutdown();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

async function main(): Promise<void> {
  const { command, flags } = parseCliArgs(process.argv);
  if (flags.help) {
    printHelp();
    return;
  }
  if (flags.version) {
    process.stdout.write(`${FLASH_MCP_VERSION}\n`);
    return;
  }

  switch (command) {
    case 'doctor':
      await runDoctor(flags);
      return;
    case 'pack-ext': {
      const extDir = path.resolve(process.cwd(), 'extension');
      const outZip = path.resolve(process.cwd(), strFlag(flags, 'out') ?? `flash-mcp-extension-v${FLASH_MCP_VERSION}.zip`);
      if (process.platform === 'win32') {
        const { execFileSync } = await import('node:child_process');
        execFileSync(
          'powershell.exe',
          ['-NoProfile', '-Command', `Compress-Archive -Path '${extDir}\\*' -DestinationPath '${outZip}' -Force`],
          { stdio: 'inherit' },
        );
      } else {
        const { execFileSync } = await import('node:child_process');
        execFileSync('zip', ['-r', outZip, '.'], { cwd: extDir, stdio: 'inherit' });
      }
      process.stdout.write(`Packed extension to ${outZip}\n`);
      return;
    }
    case 'check-update': {
      try {
        const res = await fetch('https://api.github.com/repos/Shakil-Flash/FLASH-MCP/releases/latest', {
          signal: AbortSignal.timeout(5000),
          headers: { 'user-agent': 'flash-mcp-cli' },
        });
        if (!res.ok) {
          const tagsRes = await fetch('https://api.github.com/repos/Shakil-Flash/FLASH-MCP/tags', {
            signal: AbortSignal.timeout(5000),
            headers: { 'user-agent': 'flash-mcp-cli' },
          });
          const tags = tagsRes.ok ? ((await tagsRes.json()) as Array<{ name: string }>) : [];
          const latest = tags[0]?.name ?? `v${FLASH_MCP_VERSION}`;
          process.stdout.write(`Current: v${FLASH_MCP_VERSION} · Latest tag: ${latest}\n`);
          return;
        }
        const rel = (await res.json()) as { tag_name?: string; html_url?: string };
        process.stdout.write(`Current: v${FLASH_MCP_VERSION} · Latest release: ${rel.tag_name} (${rel.html_url})\n`);
      } catch (err) {
        process.stdout.write(`Could not check updates: ${(err as Error).message}\n`);
      }
      return;
    }
    case 'init':
      runInit(flags);
      return;
    case 'bench':
      await runBench();
      return;
    case 'bridge': {
      const host = strFlag(flags, 'http-host') ?? '127.0.0.1';
      const port = strFlag(flags, 'port') ? Number(strFlag(flags, 'port')) : strFlag(flags, 'http-port') ? Number(strFlag(flags, 'http-port')) : 3849;
      const token = strFlag(flags, 'http-token') ?? strFlag(flags, 'token');
      const logger = createLogger({ level: (strFlag(flags, 'log-level') as 'debug' | 'info' | 'warn' | 'error' | 'silent') ?? 'info' });
      const bridge = await startExtensionBridge({ host, port, token, logger });
      process.stdout.write(
        `FLASH MCP Chrome Extension Bridge ready:\n` +
          `  Extension URL : ${bridge.bridgeWsUrl}\n` +
          `  CDP Endpoint  : ${bridge.cdpWsUrl}\n` +
          `  Health Check  : ${bridge.httpBaseUrl}/health\n` +
          `\nLoad unpacked extension from: ${path.resolve(process.cwd(), 'extension')}\n` +
          `Then connect MCP with: node dist/cli.js serve --cdp-url ${bridge.cdpWsUrl}\n`,
      );
      const stop = async () => {
        await bridge.close();
        process.exit(0);
      };
      process.once('SIGINT', () => void stop());
      process.once('SIGTERM', () => void stop());
      return;
    }
    case 'dashboard': {
      const configPath = strFlag(flags, 'config');
      const loaded = loadConfig({
        configPath,
        overrides: buildOverrides(flags),
      });
      const logger = createLogger({ level: loaded.config.logging.level, json: loaded.config.logging.json });
      const runtime = new FlashRuntime(loaded.config, logger);
      runtime.setConfigProvenance(loaded);
      if (configPath) {
        runtime.setConfigFilePath(configPath);
        if (flags.watch === true || loaded.config.watchConfig) runtime.enableConfigWatch(configPath);
      }
      await runtime.initialize();
      const startUrl = strFlag(flags, 'url');
      if (startUrl) {
        const tab = await runtime.tabs.ensureActiveTab();
        await runtime.navigate(tab, startUrl);
      }
      const dash = await startStandaloneDashboard(runtime, {
        host: strFlag(flags, 'http-host') ?? loaded.config.transport.httpHost,
        port: strFlag(flags, 'http-port') ? Number(strFlag(flags, 'http-port')) : 3848,
      });
      process.stdout.write(`FLASH MCP Live Dashboard ready at ${dash.url}\n`);
      const stop = async () => {
        await dash.close();
        await runtime.shutdown();
        process.exit(0);
      };
      process.once('SIGINT', () => void stop());
      process.once('SIGTERM', () => void stop());
      return;
    }
    case 'serve': {
      const configPath = strFlag(flags, 'config');
      const loaded = loadConfig({
        configPath,
        overrides: buildOverrides(flags),
      });
      const { config, sources } = loaded;
      const logger = createLogger({ level: config.logging.level, json: config.logging.json });
      logger.debug('Loaded configuration', { sources });

      // Auto-start local extension bridge relay when configured for auto/attach to ws://127.0.0.1:<port>/cdp
      let autoBridge: { close(): Promise<void> } | null = null;
      if (
        config.browser.autoStartBridge &&
        (config.browser.mode === 'auto' || config.browser.mode === 'attach') &&
        config.browser.cdpUrl
      ) {
        try {
          const parsedUrl = new URL(config.browser.cdpUrl);
          const isLocal = parsedUrl.hostname === '127.0.0.1' || parsedUrl.hostname === 'localhost';
          if (isLocal && parsedUrl.pathname === '/cdp') {
            const port = parsedUrl.port ? Number(parsedUrl.port) : 3849;
            autoBridge = await ensureExtensionBridgeRunning({ host: parsedUrl.hostname, port, logger });
          }
        } catch (err) {
          logger.warn('Auto-start extension bridge skipped', { error: (err as Error).message });
        }
      }

      const runtime = new FlashRuntime(config, logger);
      runtime.setConfigProvenance(loaded);
      if (configPath) {
        runtime.setConfigFilePath(configPath);
        if (flags.watch === true || config.watchConfig) runtime.enableConfigWatch(configPath);
      }
      if (config.transport.type === 'http') {
        const handle = await startHttpServer(runtime);
        const stop = async () => {
          await handle.close();
          await autoBridge?.close();
          process.exit(0);
        };
        process.once('SIGINT', () => void stop());
        process.once('SIGTERM', () => void stop());
      } else {
        process.once('exit', () => {
          void autoBridge?.close();
        });
        await startStdioServer(runtime);
      }
      return;
    }
    default:
      process.stderr.write(`Unknown command: ${command}\n\n`);
      printHelp();
      process.exitCode = 1;
  }
}

main().catch((err) => {
  process.stderr.write(`[FLASH FATAL] ${(err as Error).message}\n`);
  process.exit(1);
});
