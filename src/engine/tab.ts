import { CURSOR_BOOTSTRAP_SCRIPT } from '../actions/cursor.js';
import type { BlockCategory, FlashConfig } from '../config/schema.js';
import type { CdpClient, CdpSession } from './cdp-client.js';
import { RefStore } from '../snapshot/ref-store.js';
import type { SnapshotResult } from '../snapshot/types.js';
import { redactHeaders, redactText } from '../utils/redact.js';

export interface NetworkEntry {
  requestId: string;
  url: string;
  method: string;
  resourceType?: string;
  status?: number;
  statusText?: string;
  mimeType?: string;
  fromCache?: boolean;
  failed?: boolean;
  errorText?: string;
  blocked?: boolean;
  mocked?: boolean;
  requestHeaders?: Record<string, string>;
  responseHeaders?: Record<string, string>;
  postData?: string;
  startTime: number;
  endTime?: number;
  durationMs?: number;
  encodedBytes?: number;
  initiator?: string;
  responseBody?: string;
  responseBodyBase64?: boolean;
}

export interface ConsoleEntry {
  id: number;
  level: 'log' | 'debug' | 'info' | 'warn' | 'error' | 'exception' | 'browser';
  text: string;
  source?: string;
  url?: string;
  line?: number;
  column?: number;
  timestamp: number;
}

export interface DialogInfo {
  type: 'alert' | 'confirm' | 'prompt' | 'beforeunload';
  message: string;
  defaultPrompt?: string;
  url?: string;
  timestamp: number;
}

export interface DownloadInfo {
  guid: string;
  url: string;
  suggestedFilename: string;
  state: 'inProgress' | 'completed' | 'canceled';
  receivedBytes: number;
  totalBytes: number;
  timestamp: number;
}

export interface NetworkRule {
  id: string;
  kind: 'block' | 'mock' | 'headers';
  urlPattern: string;
  resourceTypes?: string[];
  status?: number;
  headers?: Record<string, string>;
  body?: string;
  contentType?: string;
}

export interface EmulationState {
  width?: number;
  height?: number;
  deviceScaleFactor?: number;
  mobile?: boolean;
  colorScheme?: 'light' | 'dark' | 'no-preference';
  userAgent?: string;
  locale?: string;
  timezone?: string;
  geolocation?: { latitude: number; longitude: number; accuracy?: number };
  offline?: boolean;
  networkPreset?: 'none' | 'slow-3g' | 'fast-3g' | '4g' | 'offline';
  cpuThrottleRate?: number;
  reducedMotion?: boolean;
}

export interface WebSocketFrameEntry {
  requestId: string;
  url: string;
  direction: 'created' | 'sent' | 'received' | 'closed' | 'error';
  opcode?: number;
  payload?: string;
  timestamp: number;
}

export interface SseEventEntry {
  requestId: string;
  url: string;
  eventName: string;
  eventId: string;
  data: string;
  timestamp: number;
}

export interface ChildSessionInfo {
  sessionId: string;
  targetId: string;
  url: string;
  session: CdpSession;
}

/**
 * Represents one open browser tab (CDP Target + flattened Session) with
 * ring buffers for network, console, dialogs, downloads, refs, and snapshots.
 */
export class FlashTab {
  public readonly session: CdpSession;
  public readonly refs = new RefStore();
  public lastSnapshot: SnapshotResult | null = null;
  public lastSnapshotByMode = new Map<string, SnapshotResult>();
  public url = 'about:blank';
  public title = '';
  public mainFrameId = '';
  public activeDialog: DialogInfo | null = null;
  public networkEntries: NetworkEntry[] = [];
  public wsFrames: WebSocketFrameEntry[] = [];
  public sseEvents: SseEventEntry[] = [];
  public consoleEntries: ConsoleEntry[] = [];
  public downloads: DownloadInfo[] = [];
  public networkRules: NetworkRule[] = [];
  public originHeaders: Record<string, string> = {};
  public blockedCategories: Set<BlockCategory> = new Set();
  public blockedUrlPatterns: string[] = [];
  public childSessions = new Map<string, ChildSessionInfo>();
  public emulation: EmulationState = {};
  public fetchEnabled = false;
  public lastActivityAt = Date.now();
  public readonly createdAt = Date.now();
  public baselines = new Map<string, { pngBase64: string; width: number; height: number; capturedAt: number }>();

  private networkById = new Map<string, NetworkEntry>();
  private wsUrlsById = new Map<string, string>();
  private nextConsoleId = 1;
  private consoleCursorWhenLastAction = 0;
  private errorCursorWhenLastAction = 0;
  private unsubscribers: Array<() => void> = [];
  private disposed = false;
  private navigationListeners = new Set<(url: string) => void>();

  public requestInterceptorHook?: (params: Record<string, unknown>) => Promise<void>;

  constructor(
    public readonly id: string,
    public readonly targetId: string,
    public readonly browserContextId: string | undefined,
    public readonly client: CdpClient,
    sessionId: string,
    private getConfig: () => FlashConfig,
    private applyDefaultViewport = true,
  ) {
    this.session = client.session(sessionId);
  }

  get isDisposed(): boolean {
    return this.disposed;
  }

  async initialize(): Promise<void> {
    const cfg = this.getConfig();
    this.wireEvents();

    // Enable essential CDP domains in parallel for maximum cold-start speed.
    await Promise.all([
      this.session.send('Page.enable'),
      this.session.send('Runtime.enable'),
      this.session.send('Network.enable', { maxPostDataSize: 65536 }),
      this.session.send('Log.enable'),
      this.session.send('DOM.enable'),
      this.session.send('Accessibility.enable'),
      ...(cfg.snapshot.includeOOPIFs
        ? [
            this.session
              .send('Target.setAutoAttach', {
                autoAttach: true,
                waitForDebuggerOnStart: false,
                flatten: true,
              })
              .catch(() => undefined),
          ]
        : []),
    ]);

    // Capture mainFrameId and current URL/title
    try {
      const frameTree = await this.session.send<{
        frameTree: { frame: { id: string; url: string } };
      }>('Page.getFrameTree');
      this.mainFrameId = frameTree.frameTree.frame.id;
      this.url = frameTree.frameTree.frame.url || 'about:blank';
    } catch {
      // ignore
    }

    // Apply initial viewport & config settings in parallel.
    // Skip forced viewport override when attached to a live user browser/extension
    // so we never shrink the user's actual Chrome tab!
    const setupOps: Promise<unknown>[] = [];
    if (this.applyDefaultViewport) {
      setupOps.push(
        this.session.send('Emulation.setDeviceMetricsOverride', {
          width: cfg.browser.viewport.width,
          height: cfg.browser.viewport.height,
          deviceScaleFactor: cfg.browser.viewport.deviceScaleFactor,
          mobile: false,
        }),
      );
    }

    if (cfg.browser.userAgent) {
      setupOps.push(this.session.send('Network.setUserAgentOverride', { userAgent: cfg.browser.userAgent }));
    }
    if (cfg.browser.timezone) {
      setupOps.push(
        this.session.send('Emulation.setTimezoneOverride', { timezoneId: cfg.browser.timezone }).catch(() => undefined),
      );
    }
    if (cfg.browser.locale) {
      setupOps.push(
        this.session.send('Emulation.setLocaleOverride', { locale: cfg.browser.locale }).catch(() => undefined),
      );
    }
    if (cfg.browser.ignoreHTTPSErrors) {
      setupOps.push(this.session.send('Security.setIgnoreCertificateErrors', { ignore: true }).catch(() => undefined));
    }
    if (cfg.performance.disableAnimations) {
      setupOps.push(
        this.session
          .send('Page.addScriptToEvaluateOnNewDocument', {
            source: `(() => {
              const s = document.createElement('style');
              s.id = '__flash_no_anim__';
              s.textContent = '*,*::before,*::after{animation-duration:0s!important;animation-delay:0s!important;transition-duration:0s!important;transition-delay:0s!important;scroll-behavior:auto!important;}';
              (document.head || document.documentElement).appendChild(s);
            })();`,
          })
          .catch(() => undefined),
      );
    }
    if (cfg.performance.visualCursor && cfg.performance.cursorMode !== 'instant') {
      setupOps.push(
        this.session
          .send('Page.addScriptToEvaluateOnNewDocument', { source: CURSOR_BOOTSTRAP_SCRIPT })
          .catch(() => undefined),
      );
    }

    await Promise.all(setupOps);

    // Track configured performance blocking defaults
    this.blockedCategories = new Set(cfg.performance.blockCategories);
    this.blockedUrlPatterns = [...cfg.performance.blockUrlPatterns];
  }

  onNavigate(cb: (url: string) => void): () => void {
    this.navigationListeners.add(cb);
    return () => this.navigationListeners.delete(cb);
  }

  markActionBoundary(): { consoleLen: number; url: string } {
    this.lastActivityAt = Date.now();
    this.consoleCursorWhenLastAction = this.nextConsoleId - 1;
    this.errorCursorWhenLastAction = this.consoleEntries.filter((e) => e.level === 'error' || e.level === 'exception').length;
    return { consoleLen: this.consoleCursorWhenLastAction, url: this.url };
  }

  getNewErrorsSinceBoundary(): ConsoleEntry[] {
    const errors = this.consoleEntries.filter((e) => e.id > this.consoleCursorWhenLastAction && (e.level === 'error' || e.level === 'exception'));
    void this.errorCursorWhenLastAction;
    return errors;
  }

  async refreshTitle(): Promise<string> {
    try {
      const res = await this.session.send<{ result: { value?: string } }>('Runtime.evaluate', {
        expression: 'document.title',
        returnByValue: true,
      });
      this.title = String(res.result?.value ?? '');
    } catch {
      // ignore during transitions
    }
    return this.title;
  }

  getSessionById(sessionId?: string): CdpSession {
    if (!sessionId || sessionId === this.session.sessionId) return this.session;
    const child = this.childSessions.get(sessionId);
    return child ? child.session : this.session;
  }

  clearBuffers(kind: 'all' | 'network' | 'console' | 'ws' | 'sse' = 'all'): void {
    if (kind === 'all' || kind === 'network') {
      this.networkEntries = [];
      this.networkById.clear();
    }
    if (kind === 'all' || kind === 'console') {
      this.consoleEntries = [];
    }
    if (kind === 'all' || kind === 'ws') {
      this.wsFrames = [];
    }
    if (kind === 'all' || kind === 'sse') {
      this.sseEvents = [];
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const unsub of this.unsubscribers) unsub();
    this.unsubscribers = [];
    this.childSessions.clear();
    this.navigationListeners.clear();
  }

  recordBlockedNetwork(url: string, method: string, resourceType?: string, reason = 'blocked'): void {
    this.pushNetworkEntry({
      requestId: `flash-block-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      url,
      method,
      resourceType,
      blocked: true,
      failed: true,
      errorText: reason,
      startTime: Date.now(),
      endTime: Date.now(),
      durationMs: 0,
    });
  }

  recordMockedNetwork(url: string, method: string, status: number, resourceType?: string): void {
    this.pushNetworkEntry({
      requestId: `flash-mock-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      url,
      method,
      resourceType,
      status,
      mocked: true,
      startTime: Date.now(),
      endTime: Date.now(),
      durationMs: 0,
    });
  }

  private wireEvents(): void {
    this.unsubscribers.push(
      this.session.on('Page.frameNavigated', (p) => {
        const frame = p.frame as { id?: string; parentId?: string; url?: string } | undefined;
        if (!frame) return;
        if (!frame.parentId) {
          this.mainFrameId = frame.id ?? this.mainFrameId;
          if (frame.url) {
            this.url = frame.url;
            for (const cb of this.navigationListeners) cb(this.url);
          }
          // Full document navigation invalidates live backendDOMNodeIds (refs remain healable on next snapshot)
        }
      }),
      this.session.on('Page.navigatedWithinDocument', (p) => {
        const frameId = p.frameId as string | undefined;
        const url = p.url as string | undefined;
        if (url && (!frameId || frameId === this.mainFrameId)) {
          this.url = url;
          for (const cb of this.navigationListeners) cb(this.url);
        }
      }),
      this.session.on('Page.javascriptDialogOpening', (p) => {
        this.activeDialog = {
          type: (p.type as DialogInfo['type']) ?? 'alert',
          message: String(p.message ?? ''),
          defaultPrompt: p.defaultPrompt ? String(p.defaultPrompt) : undefined,
          url: p.url ? String(p.url) : undefined,
          timestamp: Date.now(),
        };
      }),
      this.session.on('Page.javascriptDialogClosed', () => {
        this.activeDialog = null;
      }),
      this.session.on('Page.downloadWillBegin', (p) => {
        this.downloads.push({
          guid: String(p.guid ?? ''),
          url: String(p.url ?? ''),
          suggestedFilename: String(p.suggestedFilename ?? ''),
          state: 'inProgress',
          receivedBytes: 0,
          totalBytes: 0,
          timestamp: Date.now(),
        });
        if (this.downloads.length > 100) this.downloads.shift();
      }),
      this.session.on('Page.downloadProgress', (p) => {
        const guid = String(p.guid ?? '');
        const entry = this.downloads.find((d) => d.guid === guid);
        if (entry) {
          entry.state = (p.state as DownloadInfo['state']) ?? entry.state;
          entry.receivedBytes = Number(p.receivedBytes ?? entry.receivedBytes);
          entry.totalBytes = Number(p.totalBytes ?? entry.totalBytes);
        }
      }),
      this.session.on('Runtime.consoleAPICalled', (p) => {
        const type = String(p.type ?? 'log');
        const args = Array.isArray(p.args) ? (p.args as Array<Record<string, unknown>>) : [];
        const text = args.map(formatRemoteObject).join(' ');
        const level: ConsoleEntry['level'] =
          type === 'warning'
            ? 'warn'
            : type === 'error'
              ? 'error'
              : type === 'info'
                ? 'info'
                : type === 'debug'
                  ? 'debug'
                  : 'log';
        const stack = p.stackTrace as { callFrames?: Array<{ url?: string; lineNumber?: number; columnNumber?: number }> } | undefined;
        const top = stack?.callFrames?.[0];
        this.pushConsoleEntry({
          level,
          text: redactText(text),
          source: 'console',
          url: top?.url,
          line: top?.lineNumber,
          column: top?.columnNumber,
        });
      }),
      this.session.on('Runtime.exceptionThrown', (p) => {
        const details = (p.exceptionDetails ?? {}) as {
          text?: string;
          url?: string;
          lineNumber?: number;
          columnNumber?: number;
          exception?: { description?: string; value?: unknown };
        };
        const text = details.exception?.description ?? String(details.exception?.value ?? details.text ?? 'Uncaught exception');
        this.pushConsoleEntry({
          level: 'exception',
          text: redactText(text),
          source: 'exception',
          url: details.url,
          line: details.lineNumber,
          column: details.columnNumber,
        });
      }),
      this.session.on('Log.entryAdded', (p) => {
        const entry = (p.entry ?? {}) as { level?: string; text?: string; source?: string; url?: string; lineNumber?: number };
        const level: ConsoleEntry['level'] = entry.level === 'error' ? 'error' : entry.level === 'warning' ? 'warn' : 'browser';
        this.pushConsoleEntry({
          level,
          text: redactText(String(entry.text ?? '')),
          source: entry.source ?? 'browser',
          url: entry.url,
          line: entry.lineNumber,
        });
      }),
      this.session.on('Network.requestWillBeSent', (p) => {
        const req = (p.request ?? {}) as {
          url?: string;
          method?: string;
          headers?: Record<string, unknown>;
          postData?: string;
        };
        const requestId = String(p.requestId ?? '');
        if (!requestId) return;
        const cfg = this.getConfig();
        const initiator = p.initiator as { type?: string; url?: string } | undefined;
        this.pushNetworkEntry({
          requestId,
          url: String(req.url ?? ''),
          method: String(req.method ?? 'GET'),
          resourceType: p.type ? String(p.type) : undefined,
          requestHeaders: redactHeaders(req.headers, cfg.security.redactHeaders),
          postData: req.postData ? redactText(req.postData.slice(0, 4096)) : undefined,
          startTime: Date.now(),
          initiator: initiator?.url ?? initiator?.type,
        });
      }),
      this.session.on('Network.responseReceived', (p) => {
        const requestId = String(p.requestId ?? '');
        const res = (p.response ?? {}) as {
          status?: number;
          statusText?: string;
          mimeType?: string;
          headers?: Record<string, unknown>;
          fromDiskCache?: boolean;
          fromServiceWorker?: boolean;
        };
        const entry = this.networkById.get(requestId);
        if (!entry) return;
        const cfg = this.getConfig();
        entry.status = res.status;
        entry.statusText = res.statusText;
        entry.mimeType = res.mimeType;
        entry.fromCache = Boolean(res.fromDiskCache || res.fromServiceWorker);
        entry.responseHeaders = redactHeaders(res.headers, cfg.security.redactHeaders);
        if (p.type) entry.resourceType = String(p.type);
      }),
      this.session.on('Network.loadingFinished', (p) => {
        const requestId = String(p.requestId ?? '');
        const entry = this.networkById.get(requestId);
        if (!entry) return;
        entry.endTime = Date.now();
        entry.durationMs = entry.endTime - entry.startTime;
        entry.encodedBytes = Number(p.encodedDataLength ?? 0);

        const cfg = this.getConfig();
        if (
          cfg.performance.captureResponseBodies &&
          entry.mimeType &&
          /json|text|xml|javascript|html|css/.test(entry.mimeType) &&
          (entry.encodedBytes ?? 0) <= cfg.performance.maxResponseBodyBytes
        ) {
          void this.session
            .send<{ body?: string; base64Encoded?: boolean }>('Network.getResponseBody', { requestId })
            .then((bodyRes) => {
              if (typeof bodyRes.body === 'string') {
                entry.responseBody = bodyRes.body.slice(0, cfg.performance.maxResponseBodyBytes);
                entry.responseBodyBase64 = Boolean(bodyRes.base64Encoded);
              }
            })
            .catch(() => undefined);
        }
      }),
      this.session.on('Network.loadingFailed', (p) => {
        const requestId = String(p.requestId ?? '');
        const entry = this.networkById.get(requestId);
        if (!entry) return;
        entry.failed = true;
        entry.errorText = p.errorText ? String(p.errorText) : 'Failed';
        entry.blocked = Boolean(p.blockedReason);
        entry.endTime = Date.now();
        entry.durationMs = entry.endTime - entry.startTime;
      }),
      this.session.on('Fetch.requestPaused', (p) => {
        if (this.requestInterceptorHook) {
          void this.requestInterceptorHook(p);
        } else {
          const requestId = String(p.requestId ?? '');
          if (requestId) {
            void this.session.send('Fetch.continueRequest', { requestId }).catch(() => undefined);
          }
        }
      }),
      // Cross-origin iframe (OOPIF) auto-attachment
      this.session.on('Target.attachedToTarget', (p) => {
        const sid = p.sessionId as string | undefined;
        const tInfo = p.targetInfo as { targetId?: string; type?: string; url?: string } | undefined;
        if (!sid || !tInfo || tInfo.type !== 'iframe') return;
        const childSession = this.client.session(sid);
        this.childSessions.set(sid, {
          sessionId: sid,
          targetId: tInfo.targetId ?? '',
          url: tInfo.url ?? '',
          session: childSession,
        });
        void Promise.all([
          childSession.send('DOM.enable').catch(() => undefined),
          childSession.send('Accessibility.enable').catch(() => undefined),
          childSession.send('Runtime.enable').catch(() => undefined),
          childSession.send('Page.enable').catch(() => undefined),
          childSession.send('Runtime.runIfWaitingForDebugger').catch(() => undefined),
        ]);
        childSession.on('Page.frameNavigated', (fp) => {
          const fr = fp.frame as { parentId?: string; url?: string } | undefined;
          if (fr && !fr.parentId && fr.url) {
            const info = this.childSessions.get(sid);
            if (info) info.url = fr.url;
          }
        });
      }),
      this.session.on('Target.detachedFromTarget', (p) => {
        const sid = p.sessionId as string | undefined;
        if (sid) this.childSessions.delete(sid);
      }),
      // WebSocket frame inspection
      this.session.on('Network.webSocketCreated', (p) => {
        const requestId = String(p.requestId ?? '');
        const url = String(p.url ?? '');
        this.wsUrlsById.set(requestId, url);
        this.pushWsFrame({ requestId, url, direction: 'created', timestamp: Date.now() });
      }),
      this.session.on('Network.webSocketFrameSent', (p) => {
        const requestId = String(p.requestId ?? '');
        const res = (p.response ?? {}) as { opcode?: number; payloadData?: string };
        this.pushWsFrame({
          requestId,
          url: this.wsUrlsById.get(requestId) ?? '',
          direction: 'sent',
          opcode: res.opcode,
          payload: redactText(String(res.payloadData ?? '').slice(0, 4096)),
          timestamp: Date.now(),
        });
      }),
      this.session.on('Network.webSocketFrameReceived', (p) => {
        const requestId = String(p.requestId ?? '');
        const res = (p.response ?? {}) as { opcode?: number; payloadData?: string };
        this.pushWsFrame({
          requestId,
          url: this.wsUrlsById.get(requestId) ?? '',
          direction: 'received',
          opcode: res.opcode,
          payload: redactText(String(res.payloadData ?? '').slice(0, 4096)),
          timestamp: Date.now(),
        });
      }),
      this.session.on('Network.webSocketClosed', (p) => {
        const requestId = String(p.requestId ?? '');
        this.pushWsFrame({
          requestId,
          url: this.wsUrlsById.get(requestId) ?? '',
          direction: 'closed',
          timestamp: Date.now(),
        });
      }),
      this.session.on('Network.webSocketFrameError', (p) => {
        const requestId = String(p.requestId ?? '');
        this.pushWsFrame({
          requestId,
          url: this.wsUrlsById.get(requestId) ?? '',
          direction: 'error',
          payload: String(p.errorMessage ?? 'WebSocket error'),
          timestamp: Date.now(),
        });
      }),
      // Server-Sent Events (EventSource) inspection
      this.session.on('Network.eventSourceMessageReceived', (p) => {
        const requestId = String(p.requestId ?? '');
        const net = this.networkById.get(requestId);
        this.pushSseEvent({
          requestId,
          url: net?.url ?? '',
          eventName: String(p.eventName ?? 'message'),
          eventId: String(p.eventId ?? ''),
          data: redactText(String(p.data ?? '').slice(0, 4096)),
          timestamp: Date.now(),
        });
      }),
    );
  }

  private pushWsFrame(entry: WebSocketFrameEntry): void {
    const limit = this.getConfig().performance.networkBufferSize;
    this.wsFrames.push(entry);
    while (this.wsFrames.length > limit) this.wsFrames.shift();
  }

  private pushSseEvent(entry: SseEventEntry): void {
    const limit = this.getConfig().performance.networkBufferSize;
    this.sseEvents.push(entry);
    while (this.sseEvents.length > limit) this.sseEvents.shift();
  }

  private pushNetworkEntry(entry: NetworkEntry): void {
    const limit = this.getConfig().performance.networkBufferSize;
    this.networkEntries.push(entry);
    this.networkById.set(entry.requestId, entry);
    while (this.networkEntries.length > limit) {
      const removed = this.networkEntries.shift();
      if (removed) this.networkById.delete(removed.requestId);
    }
  }

  private pushConsoleEntry(entry: Omit<ConsoleEntry, 'id' | 'timestamp'>): void {
    const limit = this.getConfig().performance.consoleBufferSize;
    this.consoleEntries.push({
      ...entry,
      id: this.nextConsoleId++,
      timestamp: Date.now(),
    });
    while (this.consoleEntries.length > limit) {
      this.consoleEntries.shift();
    }
  }
}

function formatRemoteObject(arg: Record<string, unknown>): string {
  if ('value' in arg) {
    const v = arg.value;
    if (v === null) return 'null';
    if (v === undefined) return 'undefined';
    if (typeof v === 'object') {
      try {
        return JSON.stringify(v);
      } catch {
        return String(v);
      }
    }
    return String(v);
  }
  if (typeof arg.description === 'string') return arg.description;
  return String(arg.type ?? '[object]');
}
