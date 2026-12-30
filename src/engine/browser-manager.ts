import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { FlashConfig } from '../config/schema.js';
import { getDefaultDataDir } from '../config/loader.js';
import { FlashError } from '../utils/errors.js';
import type { Logger } from '../utils/logger.js';
import { pickBestBrowser } from './browser-finder.js';
import { CdpClient } from './cdp-client.js';

export interface BrowserInfo {
  mode: 'launch' | 'attach';
  executablePath?: string;
  browserName?: string;
  wsEndpoint: string;
  product?: string;
  userAgent?: string;
  pid?: number;
  profileDir?: string;
  isTempProfile: boolean;
  headless: boolean;
  connectedAt: number;
}

const DEFAULT_LAUNCH_ARGS = [
  '--disable-background-networking',
  '--disable-background-timer-throttling',
  '--disable-backgrounding-occluded-windows',
  '--disable-breakpad',
  '--disable-client-side-phishing-detection',
  '--disable-component-update',
  '--disable-default-apps',
  '--disable-dev-shm-usage',
  '--disable-extensions',
  '--disable-features=Translate,BackForwardCache,AcceptCHFrame,MediaRouter,OptimizationHints',
  '--disable-hang-monitor',
  '--disable-ipc-flooding-protection',
  '--disable-popup-blocking',
  '--disable-prompt-on-repost',
  '--disable-renderer-backgrounding',
  '--disable-sync',
  '--enable-features=NetworkService,NetworkServiceInProcess',
  '--metrics-recording-only',
  '--no-default-browser-check',
  '--no-first-run',
  '--password-store=basic',
  '--use-mock-keychain',
  '--remote-debugging-port=0',
  '--remote-allow-origins=*',
];

async function resolveWsEndpoint(cdpUrl: string, timeoutMs: number): Promise<string> {
  const trimmed = cdpUrl.trim();
  if (trimmed.startsWith('ws://') || trimmed.startsWith('wss://')) {
    return trimmed;
  }
  const base = trimmed.replace(/\/+$/, '');
  const versionUrl = `${base}/json/version`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(versionUrl, { signal: controller.signal });
    if (!res.ok) {
      throw new FlashError('BROWSER_DISCONNECTED', `CDP HTTP endpoint returned ${res.status}: ${versionUrl}`);
    }
    const json = (await res.json()) as { webSocketDebuggerUrl?: string };
    if (!json.webSocketDebuggerUrl) {
      throw new FlashError('BROWSER_DISCONNECTED', `Missing webSocketDebuggerUrl in ${versionUrl}`);
    }
    return json.webSocketDebuggerUrl;
  } finally {
    clearTimeout(timer);
  }
}

export class BrowserManager {
  private client: CdpClient | null = null;
  private proc: ChildProcess | null = null;
  private info: BrowserInfo | null = null;
  private connectPromise: Promise<CdpClient> | null = null;
  private onDisconnectCallbacks = new Set<() => void>();

  constructor(
    private getConfig: () => FlashConfig,
    private logger: Logger,
  ) {}

  get isConnected(): boolean {
    return this.client !== null && !this.client.isClosed;
  }

  getInfo(): BrowserInfo | null {
    return this.info;
  }

  getClient(): CdpClient | null {
    return this.client && !this.client.isClosed ? this.client : null;
  }

  onDisconnect(cb: () => void): () => void {
    this.onDisconnectCallbacks.add(cb);
    return () => {
      this.onDisconnectCallbacks.delete(cb);
    };
  }

  async ensureConnected(): Promise<CdpClient> {
    if (this.client && !this.client.isClosed) {
      return this.client;
    }
    if (this.connectPromise) {
      return this.connectPromise;
    }
    this.connectPromise = this.connectInternal().finally(() => {
      this.connectPromise = null;
    });
    return this.connectPromise;
  }

  async attach(cdpUrl: string): Promise<BrowserInfo> {
    await this.close();
    const cfg = this.getConfig();
    const wsEndpoint = await resolveWsEndpoint(cdpUrl, cfg.performance.cdpTimeoutMs);
    const client = await CdpClient.connect(wsEndpoint, {
      timeoutMs: cfg.performance.cdpTimeoutMs,
      logger: this.logger.child('cdp'),
    });
    this.bindClient(client);
    let version: { product?: string; userAgent?: string } = {};
    try {
      version = await client.send('Browser.getVersion');
    } catch {
      // ignore on minimal CDP targets
    }
    this.info = {
      mode: 'attach',
      wsEndpoint,
      product: version.product,
      userAgent: version.userAgent,
      isTempProfile: false,
      headless: false,
      connectedAt: Date.now(),
    };
    this.logger.info('Attached to existing browser', { wsEndpoint, product: version.product });
    return this.info;
  }

  async restart(): Promise<BrowserInfo> {
    await this.close();
    await this.ensureConnected();
    return this.info!;
  }

  async close(): Promise<void> {
    const info = this.info;
    const proc = this.proc;
    const client = this.client;

    this.client = null;
    this.proc = null;
    this.info = null;

    if (client) {
      if (info?.mode === 'launch' && !this.getConfig().browser.keepBrowserOpen) {
        try {
          await client.send('Browser.close', undefined, undefined, 2500);
        } catch {
          // fall back to process kill
        }
      }
      await client.close();
    }

    if (proc && proc.exitCode === null && !this.getConfig().browser.keepBrowserOpen) {
      await this.terminateProcess(proc);
    }

    if (info?.isTempProfile && info.profileDir && !this.getConfig().browser.keepBrowserOpen) {
      // Best-effort cleanup of temp profile directory
      try {
        fs.rmSync(info.profileDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
      } catch {
        // Windows sometimes keeps lock briefly
      }
    }
  }

  private async connectInternal(): Promise<CdpClient> {
    const cfg = this.getConfig();
    const bCfg = cfg.browser;

    if (bCfg.mode === 'attach' || (bCfg.mode === 'auto' && (bCfg.cdpUrl || bCfg.debuggingPort))) {
      const targetUrl = bCfg.cdpUrl ?? `http://127.0.0.1:${bCfg.debuggingPort ?? 9222}`;
      try {
        await this.attach(targetUrl);
        return this.client!;
      } catch (err) {
        if (bCfg.mode === 'attach') throw err;
        this.logger.warn('Auto attach failed, launching browser instead', { error: (err as Error).message });
      }
    }

    const discovered = pickBestBrowser(bCfg.executablePath, bCfg.headless);
    if (!discovered) {
      throw new FlashError(
        'BROWSER_NOT_FOUND',
        'No Chromium-based browser found (Chrome, Edge, Brave, or Playwright Chromium cache).',
        {
          hint: 'Set browser.executablePath or FLASH_MCP_BROWSER_PATH, or install Google Chrome / Chromium.',
        },
      );
    }

    const { profileDir, isTempProfile } = this.prepareProfileDir(cfg);
    const args = this.buildLaunchArgs(cfg, profileDir);

    this.logger.debug('Launching browser', {
      browser: discovered.name,
      executable: discovered.executablePath,
      headless: bCfg.headless,
      profileDir,
    });

    const proc = spawn(discovered.executablePath, args, {
      stdio: ['ignore', 'ignore', 'pipe'],
      windowsHide: bCfg.headless,
    });

    let wsEndpoint: string;
    try {
      wsEndpoint = await this.waitForWsEndpoint(proc, cfg.performance.navigationTimeoutMs);
    } catch (err) {
      await this.terminateProcess(proc);
      if (isTempProfile) {
        try {
          fs.rmSync(profileDir, { recursive: true, force: true });
        } catch {
          // ignore
        }
      }
      throw err;
    }

    const client = await CdpClient.connect(wsEndpoint, {
      timeoutMs: cfg.performance.cdpTimeoutMs,
      logger: this.logger.child('cdp'),
    });

    this.proc = proc;
    this.bindClient(client);

    proc.once('exit', () => {
      if (this.proc === proc) {
        this.proc = null;
      }
    });

    let version: { product?: string; userAgent?: string } = {};
    try {
      version = await client.send('Browser.getVersion');
    } catch {
      // ignore
    }

    this.info = {
      mode: 'launch',
      executablePath: discovered.executablePath,
      browserName: discovered.name,
      wsEndpoint,
      product: version.product,
      userAgent: version.userAgent,
      pid: proc.pid,
      profileDir,
      isTempProfile,
      headless: bCfg.headless,
      connectedAt: Date.now(),
    };

    this.logger.info('Browser ready', {
      browser: discovered.name,
      product: version.product,
      pid: proc.pid,
      headless: bCfg.headless,
    });

    return client;
  }

  private bindClient(client: CdpClient): void {
    this.client = client;
    client.onClose(() => {
      if (this.client === client) {
        this.client = null;
        this.info = null;
        for (const cb of this.onDisconnectCallbacks) {
          try {
            cb();
          } catch {
            // ignore
          }
        }
      }
    });
  }

  private prepareProfileDir(cfg: FlashConfig): { profileDir: string; isTempProfile: boolean } {
    if (cfg.browser.userDataDir) {
      const dir = path.resolve(cfg.browser.userDataDir);
      fs.mkdirSync(dir, { recursive: true });
      return { profileDir: dir, isTempProfile: false };
    }
    if (cfg.browser.profile) {
      const dataDir = cfg.plugins.dataDir ?? getDefaultDataDir();
      const safeName = cfg.browser.profile.replace(/[^a-zA-Z0-9._-]/g, '_');
      const dir = path.join(dataDir, 'profiles', safeName);
      fs.mkdirSync(dir, { recursive: true });
      return { profileDir: dir, isTempProfile: false };
    }
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'flash-mcp-'));
    return { profileDir: dir, isTempProfile: true };
  }

  private buildLaunchArgs(cfg: FlashConfig, profileDir: string): string[] {
    const bCfg = cfg.browser;
    const ignored = new Set(bCfg.ignoreDefaultArgs);
    const args = DEFAULT_LAUNCH_ARGS.filter((a) => !ignored.has(a));

    args.push(`--user-data-dir=${profileDir}`);
    args.push(`--window-size=${bCfg.viewport.width},${bCfg.viewport.height}`);

    if (bCfg.headless) {
      args.push('--headless=new');
      args.push('--disable-gpu-sandbox');
    }
    if (bCfg.proxy) {
      args.push(`--proxy-server=${bCfg.proxy}`);
    }
    if (bCfg.userAgent) {
      args.push(`--user-agent=${bCfg.userAgent}`);
    }
    if (bCfg.locale) {
      args.push(`--lang=${bCfg.locale}`);
    }
    if (bCfg.ignoreHTTPSErrors) {
      args.push('--ignore-certificate-errors');
    }
    for (const extra of bCfg.args) {
      args.push(extra);
    }
    args.push('about:blank');
    return args;
  }

  private waitForWsEndpoint(proc: ChildProcess, timeoutMs: number): Promise<string> {
    return new Promise((resolve, reject) => {
      let stderrBuf = '';
      let settled = false;

      const finish = (fn: () => void) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        fn();
      };

      const timer = setTimeout(() => {
        finish(() =>
          reject(
            new FlashError('BROWSER_LAUNCH_FAILED', `Timed out waiting for browser DevTools endpoint (${timeoutMs}ms)`, {
              details: { stderr: stderrBuf.slice(-1000) },
            }),
          ),
        );
      }, timeoutMs);

      proc.stderr?.on('data', (chunk: Buffer) => {
        const text = chunk.toString('utf8');
        stderrBuf += text;
        const match = stderrBuf.match(/DevTools listening on (ws:\/\/\S+)/);
        if (match) {
          finish(() => resolve(match[1]));
        }
      });

      proc.once('error', (err) => {
        finish(() =>
          reject(new FlashError('BROWSER_LAUNCH_FAILED', `Failed to spawn browser: ${err.message}`, { cause: err })),
        );
      });

      proc.once('exit', (code, signal) => {
        finish(() =>
          reject(
            new FlashError('BROWSER_LAUNCH_FAILED', `Browser exited prematurely (code=${code}, signal=${signal})`, {
              details: { stderr: stderrBuf.slice(-1000) },
            }),
          ),
        );
      });
    });
  }

  private async terminateProcess(proc: ChildProcess): Promise<void> {
    if (proc.exitCode !== null) return;
    await new Promise<void>((resolve) => {
      const done = () => {
        clearTimeout(killTimer);
        resolve();
      };
      proc.once('exit', done);
      const killTimer = setTimeout(() => {
        try {
          proc.kill('SIGKILL');
        } catch {
          // ignore
        }
        resolve();
      }, 2000);
      try {
        proc.kill('SIGTERM');
      } catch {
        done();
      }
    });
  }
}
