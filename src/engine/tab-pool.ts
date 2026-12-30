import type { FlashConfig } from '../config/schema.js';
import { FlashError } from '../utils/errors.js';
import type { Logger } from '../utils/logger.js';
import type { BrowserManager } from './browser-manager.js';
import { FlashTab, type EmulationState } from './tab.js';

export interface TabSummary {
  id: string;
  active: boolean;
  url: string;
  title: string;
  browserContextId?: string;
  hasDialog: boolean;
  networkCount: number;
  consoleCount: number;
}

export class TabPool {
  private tabs = new Map<string, FlashTab>();
  private activeTabId: string | null = null;
  private contexts = new Set<string>();
  private nextTabNum = 1;
  private onTabCreatedCallbacks = new Set<(tab: FlashTab) => Promise<void> | void>();

  constructor(
    private browser: BrowserManager,
    private getConfig: () => FlashConfig,
    private logger: Logger,
  ) {
    this.browser.onDisconnect(() => {
      for (const tab of this.tabs.values()) tab.dispose();
      this.tabs.clear();
      this.contexts.clear();
      this.activeTabId = null;
    });
  }

  onTabCreated(cb: (tab: FlashTab) => Promise<void> | void): () => void {
    this.onTabCreatedCallbacks.add(cb);
    return () => this.onTabCreatedCallbacks.delete(cb);
  }

  getActiveTabIfExists(): FlashTab | null {
    if (this.activeTabId) {
      const t = this.tabs.get(this.activeTabId);
      if (t && !t.isDisposed) return t;
    }
    return null;
  }

  getTab(id?: string): FlashTab {
    if (!id) {
      const active = this.getActiveTabIfExists();
      if (active) return active;
      throw new FlashError('TAB_NOT_FOUND', 'No active tab available');
    }
    const tab = this.tabs.get(id);
    if (!tab || tab.isDisposed) {
      throw new FlashError('TAB_NOT_FOUND', `Tab "${id}" not found`, {
        details: { available: Array.from(this.tabs.keys()) },
      });
    }
    return tab;
  }

  async ensureActiveTab(): Promise<FlashTab> {
    const client = await this.browser.ensureConnected();
    const existing = this.getActiveTabIfExists();
    if (existing) return existing;

    // On first connect, reuse an existing page target (e.g. initial about:blank or attached browser tab)
    try {
      const res = await client.send<{
        targetInfos: Array<{ targetId: string; type: string; url: string; browserContextId?: string }>;
      }>('Target.getTargets');
      const pages = res.targetInfos.filter((t) => t.type === 'page' && !t.url.startsWith('devtools://'));
      if (pages.length > 0) {
        const adopted = await this.attachToTarget(pages[0].targetId, pages[0].browserContextId);
        this.activeTabId = adopted.id;
        return adopted;
      }
    } catch (err) {
      this.logger.warn('Failed to list existing targets', { error: (err as Error).message });
    }

    return this.createTab({ makeActive: true });
  }

  async createTab(options: { url?: string; browserContextId?: string; makeActive?: boolean } = {}): Promise<FlashTab> {
    const client = await this.browser.ensureConnected();
    const cfg = this.getConfig();
    if (this.tabs.size >= cfg.browser.maxTabs) {
      throw new FlashError('ACTION_FAILED', `Maximum tab limit reached (${cfg.browser.maxTabs})`, {
        hint: 'Close unused tabs with flash_tabs(action="close") or increase browser.maxTabs.',
      });
    }

    const params: Record<string, unknown> = { url: options.url ?? 'about:blank' };
    if (options.browserContextId) params.browserContextId = options.browserContextId;

    const { targetId } = await client.send<{ targetId: string }>('Target.createTarget', params);
    const tab = await this.attachToTarget(targetId, options.browserContextId);
    if (options.makeActive !== false || !this.activeTabId) {
      this.activeTabId = tab.id;
    }
    return tab;
  }

  async createContext(): Promise<string> {
    const client = await this.browser.ensureConnected();
    const res = await client.send<{ browserContextId: string }>('Target.createBrowserContext', {
      disposeOnDetach: true,
    });
    this.contexts.add(res.browserContextId);
    return res.browserContextId;
  }

  async closeContext(browserContextId: string): Promise<void> {
    const client = this.browser.getClient();
    for (const [id, tab] of this.tabs) {
      if (tab.browserContextId === browserContextId) {
        await this.closeTab(id).catch(() => undefined);
      }
    }
    this.contexts.delete(browserContextId);
    if (client) {
      await client.send('Target.disposeBrowserContext', { browserContextId }).catch(() => undefined);
    }
  }

  listContexts(): string[] {
    return Array.from(this.contexts);
  }

  switchTab(id: string): FlashTab {
    const tab = this.getTab(id);
    this.activeTabId = tab.id;
    tab.lastActivityAt = Date.now();
    void tab.session.send('Page.bringToFront').catch(() => undefined);
    return tab;
  }

  async closeTab(id: string): Promise<void> {
    const tab = this.getTab(id);
    tab.dispose();
    this.tabs.delete(id);
    const client = this.browser.getClient();
    if (client) {
      await client.send('Target.closeTarget', { targetId: tab.targetId }).catch(() => undefined);
    }
    if (this.activeTabId === id) {
      const next = this.tabs.keys().next().value as string | undefined;
      this.activeTabId = next ?? null;
    }
  }

  async listTabs(): Promise<TabSummary[]> {
    const out: TabSummary[] = [];
    for (const tab of this.tabs.values()) {
      if (tab.isDisposed) continue;
      if (!tab.title && tab.url !== 'about:blank') {
        await tab.refreshTitle();
      }
      out.push({
        id: tab.id,
        active: tab.id === this.activeTabId,
        url: tab.url,
        title: tab.title,
        browserContextId: tab.browserContextId,
        hasDialog: Boolean(tab.activeDialog),
        networkCount: tab.networkEntries.length,
        consoleCount: tab.consoleEntries.length,
      });
    }
    return out;
  }

  async applyEmulation(tab: FlashTab, emu: EmulationState): Promise<void> {
    const ops: Promise<unknown>[] = [];
    const cfg = this.getConfig();

    if (emu.width !== undefined || emu.height !== undefined || emu.deviceScaleFactor !== undefined || emu.mobile !== undefined) {
      const width = emu.width ?? tab.emulation.width ?? cfg.browser.viewport.width;
      const height = emu.height ?? tab.emulation.height ?? cfg.browser.viewport.height;
      const deviceScaleFactor = emu.deviceScaleFactor ?? tab.emulation.deviceScaleFactor ?? cfg.browser.viewport.deviceScaleFactor;
      const mobile = emu.mobile ?? tab.emulation.mobile ?? false;
      ops.push(
        tab.session.send('Emulation.setDeviceMetricsOverride', {
          width,
          height,
          deviceScaleFactor,
          mobile,
        }),
      );
      tab.emulation.width = width;
      tab.emulation.height = height;
      tab.emulation.deviceScaleFactor = deviceScaleFactor;
      tab.emulation.mobile = mobile;
    }

    if (emu.colorScheme || emu.reducedMotion !== undefined) {
      const features: Array<{ name: string; value: string }> = [];
      if (emu.colorScheme) {
        features.push({ name: 'prefers-color-scheme', value: emu.colorScheme });
        tab.emulation.colorScheme = emu.colorScheme;
      }
      if (emu.reducedMotion !== undefined) {
        features.push({ name: 'prefers-reduced-motion', value: emu.reducedMotion ? 'reduce' : 'no-preference' });
        tab.emulation.reducedMotion = emu.reducedMotion;
      }
      ops.push(tab.session.send('Emulation.setEmulatedMedia', { features }));
    }

    if (emu.userAgent !== undefined) {
      ops.push(tab.session.send('Network.setUserAgentOverride', { userAgent: emu.userAgent }));
      tab.emulation.userAgent = emu.userAgent;
    }

    if (emu.timezone !== undefined) {
      ops.push(tab.session.send('Emulation.setTimezoneOverride', { timezoneId: emu.timezone }));
      tab.emulation.timezone = emu.timezone;
    }

    if (emu.locale !== undefined) {
      ops.push(tab.session.send('Emulation.setLocaleOverride', { locale: emu.locale }));
      tab.emulation.locale = emu.locale;
    }

    if (emu.geolocation) {
      ops.push(
        tab.session.send('Emulation.setGeolocationOverride', {
          latitude: emu.geolocation.latitude,
          longitude: emu.geolocation.longitude,
          accuracy: emu.geolocation.accuracy ?? 25,
        }),
      );
      tab.emulation.geolocation = emu.geolocation;
    }

    if (emu.networkPreset !== undefined || emu.offline !== undefined) {
      const preset = emu.networkPreset ?? (emu.offline ? 'offline' : 'none');
      const profiles: Record<string, { offline: boolean; latency: number; down: number; up: number }> = {
        none: { offline: false, latency: 0, down: -1, up: -1 },
        'slow-3g': { offline: false, latency: 400, down: Math.round((400 * 1024) / 8), up: Math.round((400 * 1024) / 8) },
        'fast-3g': { offline: false, latency: 150, down: Math.round((1.6 * 1024 * 1024) / 8), up: Math.round((750 * 1024) / 8) },
        '4g': { offline: false, latency: 40, down: Math.round((12 * 1024 * 1024) / 8), up: Math.round((3 * 1024 * 1024) / 8) },
        offline: { offline: true, latency: 0, down: 0, up: 0 },
      };
      const p = profiles[preset] ?? profiles.none;
      ops.push(
        tab.session.send('Network.emulateNetworkConditions', {
          offline: p.offline,
          latency: p.latency,
          downloadThroughput: p.down,
          uploadThroughput: p.up,
        }),
      );
      tab.emulation.networkPreset = preset;
      tab.emulation.offline = p.offline;
    }

    if (emu.cpuThrottleRate !== undefined) {
      const rate = Math.max(1, Math.min(20, emu.cpuThrottleRate));
      ops.push(tab.session.send('Emulation.setCPUThrottlingRate', { rate }));
      tab.emulation.cpuThrottleRate = rate;
    }

    await Promise.all(ops);
  }

  private async attachToTarget(targetId: string, browserContextId?: string): Promise<FlashTab> {
    const client = await this.browser.ensureConnected();
    const { sessionId } = await client.send<{ sessionId: string }>('Target.attachToTarget', {
      targetId,
      flatten: true,
    });
    const id = `t${this.nextTabNum++}`;
    const isAttached = this.browser.getInfo()?.mode === 'attach';
    const tab = new FlashTab(id, targetId, browserContextId, client, sessionId, this.getConfig, !isAttached);
    await tab.initialize();
    this.tabs.set(id, tab);

    for (const cb of this.onTabCreatedCallbacks) {
      await cb(tab);
    }

    return tab;
  }
}
