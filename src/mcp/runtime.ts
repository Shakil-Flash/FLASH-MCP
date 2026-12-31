import path from 'node:path';
import { releaseAllModifierKeys } from '../actions/os-notify.js';
import { dismissBenignPopups } from '../actions/popups.js';
import { WatchManager } from './watcher.js';
import { waitForCondition } from '../actions/waiter.js';
import {
  applyConfigPatch,
  applyPerformancePreset,
  applyToolPreset,
  atomicWriteJson,
  getDefaultDataDir,
  loadConfig,
  type LoadedConfig,
} from '../config/loader.js';
import { resolveOriginPolicy, type EffectiveOriginPolicy } from '../config/origin-rules.js';
import type { FlashConfig, FlashConfigPatch, PerformanceProfile, SnapshotMode, ToolPreset } from '../config/schema.js';
import { watchConfigFile, type ConfigWatcher } from '../config/watcher.js';
import { BrowserManager } from '../engine/browser-manager.js';
import type { FlashTab } from '../engine/tab.js';
import { TabPool } from '../engine/tab-pool.js';
import { MacroStore } from '../macro/store.js';
import { syncTabInterception } from '../network/interceptor.js';
import { PluginManager } from '../plugins/manager.js';
import { SecurityGuard } from '../security/guard.js';
import { RateLimiter, Semaphore } from '../security/rate-limit.js';
import { captureSnapshot, type SnapshotOptions } from '../snapshot/builder.js';
import { diffSnapshots } from '../snapshot/diff.js';
import { injectAnnotationOverlay } from '../snapshot/overlay.js';
import type { SnapshotDiffResult, SnapshotResult } from '../snapshot/types.js';
import { CheckpointStore } from '../state/storage.js';
import { FlashError } from '../utils/errors.js';
import { createLogger, type Logger } from '../utils/logger.js';

export interface TelemetryRecord {
  tool: string;
  durationMs: number;
  cdpCalls: number;
  ok: boolean;
  tokens?: number;
  timestamp: number;
}

export class FlashRuntime {
  public config: FlashConfig;
  public persistedConfig: FlashConfig;
  public envKeys: string[] = [];
  public overrideKeys: string[] = [];
  public readonly logger: Logger;
  public readonly guard: SecurityGuard;
  public readonly rateLimiter: RateLimiter;
  public readonly semaphore: Semaphore;
  public readonly browser: BrowserManager;
  public readonly tabs: TabPool;
  public readonly checkpoints = new CheckpointStore();
  public readonly macros: MacroStore;
  public readonly plugins: PluginManager;
  public readonly watches = new WatchManager();
  public emergencyStop = false;
  public readonly telemetry: TelemetryRecord[] = [];
  public readonly startedAt = Date.now();
  private idleTimer: NodeJS.Timeout | null = null;
  private configWatcher: ConfigWatcher | null = null;
  private configFilePath?: string;
  private overridePatch: FlashConfigPatch = {};
  private ignoreNextReload = false;

  constructor(initialConfig: FlashConfig, logger?: Logger) {
    this.config = initialConfig;
    this.persistedConfig = structuredClone(initialConfig);
    this.logger =
      logger ??
      createLogger({
        level: initialConfig.logging.level,
        json: initialConfig.logging.json,
      });

    this.guard = new SecurityGuard(() => this.config.security);
    this.rateLimiter = new RateLimiter(() => this.config.security.rateLimitPerMinute);
    this.semaphore = new Semaphore(() => this.config.performance.maxConcurrency);
    this.browser = new BrowserManager(() => this.config, this.logger.child('browser'));
    this.tabs = new TabPool(this.browser, () => this.config, this.logger.child('tabs'));

    const dataDir = initialConfig.plugins.dataDir ?? getDefaultDataDir();
    const macrosDir = initialConfig.plugins.macrosDir ?? path.join(dataDir, 'macros');
    this.macros = new MacroStore(macrosDir, initialConfig.logging.maxHistorySize);
    this.plugins = new PluginManager(() => this.config, this.macros, this.logger.child('plugins'));

    // Auto-apply configured asset blocking / Fetch interception to every newly created tab.
    this.tabs.onTabCreated(async (tab) => {
      await syncTabInterception(tab);
    });
  }

  async initialize(): Promise<void> {
    if (this.config.plugins.enabled && this.config.plugins.paths.length > 0) {
      await this.plugins.loadFromPaths(this.config.plugins.paths);
    }
    this.resetIdleTimer();
  }

  resetIdleTimer(): void {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
    const ms = this.config.browser.autoCloseOnIdleMs;
    if (ms > 0) {
      this.idleTimer = setTimeout(() => {
        if (this.browser.isConnected) {
          this.logger.info(`Closing browser after ${ms}ms idle`);
          void this.browser.close();
        }
      }, ms);
      this.idleTimer.unref?.();
    }
  }

  recordTelemetry(rec: TelemetryRecord): void {
    this.telemetry.push(rec);
    if (this.telemetry.length > 300) this.telemetry.shift();
  }

  getTelemetrySummary(): {
    uptimeMs: number;
    totalCalls: number;
    errorCalls: number;
    avgLatencyMs: number;
    p95LatencyMs: number;
    totalCdpCalls: number;
    recent: TelemetryRecord[];
  } {
    const total = this.telemetry.length;
    const errors = this.telemetry.filter((t) => !t.ok).length;
    const durations = this.telemetry.map((t) => t.durationMs).sort((a, b) => a - b);
    const avg = total > 0 ? Math.round((durations.reduce((s, n) => s + n, 0) / total) * 10) / 10 : 0;
    const p95 = total > 0 ? durations[Math.min(total - 1, Math.floor(total * 0.95))] : 0;
    const totalCdpCalls = this.telemetry.reduce((s, t) => s + t.cdpCalls, 0);
    return {
      uptimeMs: Date.now() - this.startedAt,
      totalCalls: total,
      errorCalls: errors,
      avgLatencyMs: avg,
      p95LatencyMs: p95,
      totalCdpCalls,
      recent: this.telemetry.slice(-20),
    };
  }

  getCdpCallCount(): number {
    return this.browser.getClient()?.commandCount ?? 0;
  }

  async resolveTab(tabId?: string): Promise<FlashTab> {
    if (tabId) return this.tabs.getTab(tabId);
    return this.tabs.ensureActiveTab();
  }

  setConfigProvenance(loaded: LoadedConfig): void {
    this.persistedConfig = structuredClone(loaded.persistedConfig);
    this.overridePatch = structuredClone(loaded.overridePatch);
    this.envKeys = [...loaded.envKeys];
    this.overrideKeys = [...loaded.overrideKeys];
  }

  /**
   * Saves config patch merged into `persistedConfig` (never runtime env/CLI overrides),
   * writes atomically via temp+rename, and suppresses self-triggered hot-reload.
   */
  async savePersistedConfig(targetPath: string, patch?: FlashConfigPatch): Promise<FlashConfig> {
    if (patch) {
      await this.updateConfig(patch, { persist: true });
    }
    this.ignoreNextReload = true;
    atomicWriteJson(targetPath, this.persistedConfig);
    // Reset suppression flag even if watcher does not fire
    setTimeout(() => {
      this.ignoreNextReload = false;
    }, 800).unref?.();
    return this.persistedConfig;
  }

  setConfigFilePath(configPath: string): void {
    this.configFilePath = path.resolve(configPath);
  }

  getConfigFilePath(): string {
    return this.configFilePath ?? path.resolve(process.cwd(), 'flash-mcp.config.json');
  }

  enableConfigWatch(configPath: string): void {
    this.configFilePath = path.resolve(configPath);
    if (this.configWatcher) this.configWatcher.close();
    this.configWatcher = watchConfigFile(
      this.configFilePath,
      async () => {
        if (this.ignoreNextReload) {
          this.ignoreNextReload = false;
          return;
        }
        const loaded = loadConfig({
          configPath: this.configFilePath,
          overrides: this.overridePatch,
        });
        this.persistedConfig = structuredClone(loaded.persistedConfig);
        await this.updateConfig(loaded.config, { persist: false });
        this.logger.info('Hot-reloaded FLASH MCP configuration');
      },
      this.logger,
    );
  }

  getEffectiveOriginPolicy(url: string): EffectiveOriginPolicy {
    return resolveOriginPolicy(url, this.config.originRules);
  }

  checkOriginActionAllowed(tab: FlashTab, action: string): void {
    const policy = this.getEffectiveOriginPolicy(tab.url);
    if (policy.readOnly && action !== 'hover' && action !== 'focus' && action !== 'scroll' && action !== 'wait_for') {
      throw new FlashError('READ_ONLY_MODE', `Action "${action}" blocked on ${tab.url} by originRules readOnly=true`);
    }
    if (policy.allowEval === false && action === 'eval') {
      throw new FlashError('SECURITY_BLOCKED', `eval blocked on ${tab.url} by originRules allowEval=false`);
    }
  }

  async navigate(
    tab: FlashTab,
    rawUrl: string,
    waitUntil?: 'commit' | 'domcontentloaded' | 'load' | 'networkidle',
  ): Promise<{ url: string; title: string; loaderId?: string; errorText?: string; adapters: string[]; originRules: string[] }> {
    let url = this.guard.checkNavigationUrl(rawUrl);
    url = await this.plugins.runBeforeNavigate(tab, url);
    url = this.guard.checkNavigationUrl(url);

    tab.lastActivityAt = Date.now();

    // Apply per-origin blocking categories, URL patterns, and header injection BEFORE navigating
    const policy = this.getEffectiveOriginPolicy(url);
    if (policy.blockCategories !== undefined) {
      tab.blockedCategories = new Set(policy.blockCategories);
    }
    if (policy.blockUrlPatterns !== undefined) {
      tab.blockedUrlPatterns = [...policy.blockUrlPatterns];
    }
    tab.originHeaders = { ...(policy.headers ?? {}) };

    // Ensure interceptor config is synced before navigation
    await syncTabInterception(tab);

    const navRes = await tab.session.send<{ loaderId?: string; errorText?: string }>(
      'Page.navigate',
      { url },
      this.config.performance.navigationTimeoutMs,
    );
    if (navRes.errorText) {
      throw new FlashError('NETWORK_ERROR', `Navigation to ${url} failed: ${navRes.errorText}`, {
        recoverable: true,
      });
    }

    const waitMode = waitUntil ?? this.config.performance.defaultWaitUntil;
    await waitForCondition(tab, { kind: 'load', state: waitMode }, this.config.performance.navigationTimeoutMs);

    // Sync final URL & title
    const pageMeta = await tab.session
      .send<{ result?: { value?: { url: string; title: string } } }>('Runtime.evaluate', {
        expression: '({ url: location.href, title: document.title })',
        returnByValue: true,
      })
      .catch(() => null);
    if (pageMeta?.result?.value) {
      tab.url = pageMeta.result.value.url;
      tab.title = pageMeta.result.value.title;
    } else {
      tab.url = url;
    }

    // Check matching site adapters for optional waitSelector
    const matchedAdapters = this.plugins.matchAdapters(tab.url);
    for (const adapter of matchedAdapters) {
      if (adapter.waitSelector) {
        await waitForCondition(
          tab,
          { kind: 'selector', target: adapter.waitSelector, state: 'visible' },
          Math.min(5000, this.config.performance.navigationTimeoutMs),
        ).catch(() => undefined);
      }
    }

    // Reset stale previous snapshot refs on cross-origin/full nav? Keep refs clear on full document reload
    // to prevent stale cross-page ref collisions while letting diff show fresh full state on next call.
    tab.refs.clear();
    tab.lastSnapshot = null;
    tab.lastSnapshotByMode.clear();

    if (this.config.performance.autoDismissPopups) {
      await dismissBenignPopups(tab).catch(() => undefined);
    }

    await this.plugins.runAfterNavigate(tab, tab.url);

    return {
      url: tab.url,
      title: tab.title,
      loaderId: navRes.loaderId,
      adapters: matchedAdapters.map((a) => a.name),
      originRules: policy.matchedRules,
    };
  }

  async takeSnapshot(
    tab: FlashTab,
    options: SnapshotOptions & { diff?: boolean } = {},
  ): Promise<{ snapshot: SnapshotResult; diff?: SnapshotDiffResult; formatted: string; adaptersHints: string[] }> {
    const snapCfg = this.config.snapshot;
    const matched = this.plugins.matchAdapters(tab.url);
    const adapterMode = matched.find((a) => a.defaultSnapshotMode)?.defaultSnapshotMode;
    const originPolicy = this.getEffectiveOriginPolicy(tab.url);

    const effectiveMode: SnapshotMode =
      options.mode ??
      originPolicy.defaultSnapshotMode ??
      adapterMode ??
      (options.diff && tab.lastSnapshot ? tab.lastSnapshot.mode : snapCfg.defaultMode);
    const prev = tab.lastSnapshotByMode.get(effectiveMode) ?? (tab.lastSnapshot?.mode === effectiveMode ? tab.lastSnapshot : null);

    const snapshot = await captureSnapshot(
      tab,
      { ...options, mode: effectiveMode },
      {
        mode: effectiveMode,
        maxNodes: options.maxNodes ?? snapCfg.maxNodes,
        maxChars: options.maxChars ?? snapCfg.maxChars,
        tokenBudget: options.tokenBudget ?? snapCfg.tokenBudget,
        collapseRepeats: options.collapseRepeats ?? snapCfg.collapseRepeats,
        viewportOnly: options.viewportOnly ?? snapCfg.viewportOnly,
        includeIframes: options.includeIframes ?? snapCfg.includeIframes,
        includeOOPIFs: options.includeOOPIFs ?? snapCfg.includeOOPIFs,
        includeShadowDom: options.includeShadowDom ?? snapCfg.includeShadowDom,
        includeCursorHints: options.includeCursorHints ?? snapCfg.includeCursorHints,
        includeUrls: options.includeUrls ?? snapCfg.includeUrls,
        sanitizePromptInjection:
          options.sanitizePromptInjection ?? originPolicy.sanitizePromptInjection ?? snapCfg.sanitizePromptInjection,
        wrapUntrusted: options.wrapUntrusted ?? originPolicy.wrapUntrusted ?? snapCfg.wrapUntrusted,
      },
    );

    const adaptersHints = matched.map((a) => a.hints).filter((h): h is string => Boolean(h));

    if (options.diff && prev && effectiveMode !== 'markdown') {
      const diff = diffSnapshots(prev, snapshot);
      tab.lastSnapshot = snapshot;
      tab.lastSnapshotByMode.set(effectiveMode, snapshot);
      const hooked = await this.plugins.runOnSnapshot(tab, tab.url, diff.formatted);
      return { snapshot, diff, formatted: hooked, adaptersHints };
    }

    tab.lastSnapshot = snapshot;
    tab.lastSnapshotByMode.set(effectiveMode, snapshot);
    const hooked = await this.plugins.runOnSnapshot(tab, tab.url, snapshot.formatted);
    return { snapshot, formatted: hooked, adaptersHints };
  }

  async takeScreenshot(
    tab: FlashTab,
    options: {
      format?: 'png' | 'jpeg' | 'webp';
      quality?: number;
      fullPage?: boolean;
      selector?: string;
      annotate?: boolean;
    } = {},
  ): Promise<{ base64: string; mimeType: string; width: number; height: number }> {
    const format = options.format ?? 'png';
    let cleanupOverlay: (() => Promise<void>) | undefined;
    try {
      if (options.annotate) {
        if (tab.refs.size() === 0) {
          await this.takeSnapshot(tab, { mode: 'interactive' });
        }
        cleanupOverlay = await injectAnnotationOverlay(tab);
      }

      const params: Record<string, unknown> = {
        format,
        fromSurface: true,
        captureBeyondViewport: Boolean(options.fullPage),
      };
      if (format !== 'png' && options.quality !== undefined) {
        params.quality = options.quality;
      }

      let width = tab.emulation.width ?? this.config.browser.viewport.width;
      let height = tab.emulation.height ?? this.config.browser.viewport.height;

      if (options.selector) {
        const { resolveElement } = await import('../actions/resolver.js');
        const el = await resolveElement(tab, options.selector);
        params.clip = {
          x: Math.max(0, Math.floor(el.box.x)),
          y: Math.max(0, Math.floor(el.box.y)),
          width: Math.max(1, Math.ceil(el.box.width)),
          height: Math.max(1, Math.ceil(el.box.height)),
          scale: 1,
        };
        width = Math.max(1, Math.ceil(el.box.width));
        height = Math.max(1, Math.ceil(el.box.height));
      } else if (options.fullPage) {
        const metrics = await tab.session
          .send<{ cssContentSize?: { width: number; height: number } }>('Page.getLayoutMetrics')
          .catch(() => null);
        if (metrics?.cssContentSize) {
          width = Math.ceil(metrics.cssContentSize.width);
          height = Math.ceil(metrics.cssContentSize.height);
          params.clip = { x: 0, y: 0, width, height, scale: 1 };
        }
      }

      const res = await tab.session.send<{ data: string }>('Page.captureScreenshot', params);
      const mimeType = format === 'jpeg' ? 'image/jpeg' : format === 'webp' ? 'image/webp' : 'image/png';
      return { base64: res.data, mimeType, width, height };
    } finally {
      if (cleanupOverlay) await cleanupOverlay();
    }
  }

  async updateConfig(patch: FlashConfigPatch, options: { persist?: boolean } = {}): Promise<FlashConfig> {
    this.config = applyConfigPatch(this.config, patch);
    if (options.persist !== false) {
      this.persistedConfig = applyConfigPatch(this.persistedConfig, patch);
    }
    this.logger.level = this.config.logging.level;
    this.browser.getClient()?.setDefaultTimeout(this.config.performance.cdpTimeoutMs);
    this.resetIdleTimer();

    // Sync all open tabs' blocking settings if changed
    if (patch.performance) {
      const summaries = await this.tabs.listTabs();
      await Promise.all(
        summaries.map(async (s) => {
          const tab = this.tabs.getTab(s.id);
          if (patch.performance!.blockCategories !== undefined) {
            tab.blockedCategories = new Set(this.config.performance.blockCategories);
          }
          if (patch.performance!.blockUrlPatterns !== undefined) {
            tab.blockedUrlPatterns = [...this.config.performance.blockUrlPatterns];
          }
          await syncTabInterception(tab).catch(() => undefined);
        }),
      );
    }
    return this.config;
  }

  async applyPreset(preset: PerformanceProfile): Promise<FlashConfig> {
    this.config = applyPerformancePreset(this.config, preset);
    const summaries = await this.tabs.listTabs();
    await Promise.all(
      summaries.map(async (s) => {
        const tab = this.tabs.getTab(s.id);
        tab.blockedCategories = new Set(this.config.performance.blockCategories);
        await syncTabInterception(tab).catch(() => undefined);
      }),
    );
    return this.config;
  }

  applyToolPreset(preset: ToolPreset): FlashConfig {
    this.config = applyToolPreset(this.config, preset);
    return this.config;
  }

  async reloadPlugins(): Promise<number> {
    this.plugins.clear();
    if (this.config.plugins.enabled && this.config.plugins.paths.length > 0) {
      await this.plugins.loadFromPaths(this.config.plugins.paths);
    }
    return this.plugins.listPlugins().length;
  }

  checkEmergencyStop(): void {
    if (this.emergencyStop) {
      throw new FlashError('ACTION_FAILED', 'FLASH MCP is paused by Emergency STOP. Click Resume in Dashboard to continue.');
    }
  }

  async stopAll(): Promise<void> {
    this.emergencyStop = true;
    this.watches.clearAll();
    if (process.platform === 'win32' && this.config.security.allowDesktopControl) {
      await releaseAllModifierKeys().catch(() => undefined);
    }
  }

  resumeAll(): void {
    this.emergencyStop = false;
  }

  async shutdown(): Promise<void> {
    this.watches.clearAll();
    if (this.configWatcher) {
      this.configWatcher.close();
      this.configWatcher = null;
    }
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
    await this.browser.close();
  }
}
