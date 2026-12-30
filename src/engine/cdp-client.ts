import WebSocket from 'ws';
import { FlashError } from '../utils/errors.js';
import type { Logger } from '../utils/logger.js';

interface PendingCommand {
  method: string;
  sessionId?: string;
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
  timer: NodeJS.Timeout;
}

export type CdpEventHandler = (params: Record<string, unknown>, sessionId?: string) => void;

export interface CdpSession {
  readonly sessionId: string;
  send<T = Record<string, unknown>>(
    method: string,
    params?: Record<string, unknown>,
    timeoutMs?: number,
  ): Promise<T>;
  on(method: string, handler: (params: Record<string, unknown>) => void): () => void;
  detach(): Promise<void>;
}

/**
 * Lightweight, zero-overhead multiplexed Chrome DevTools Protocol client over `ws`.
 * Tracks per-command call count and supports flattened Target sessions.
 */
export class CdpClient {
  private ws: WebSocket;
  private nextId = 1;
  private pending = new Map<number, PendingCommand>();
  private eventListeners = new Map<string, Set<CdpEventHandler>>();
  private closeListeners = new Set<() => void>();
  private closed = false;
  public commandCount = 0;

  private constructor(
    ws: WebSocket,
    private defaultTimeoutMs: number,
    private logger?: Logger,
  ) {
    this.ws = ws;
    this.ws.on('message', (raw) => this.handleMessage(raw));
    this.ws.on('close', () => this.handleClose('CDP WebSocket closed'));
    this.ws.on('error', (err) => {
      this.logger?.warn('CDP socket error', { error: err.message });
    });
  }

  static async connect(
    wsUrl: string,
    options: { timeoutMs?: number; logger?: Logger } = {},
  ): Promise<CdpClient> {
    const timeoutMs = options.timeoutMs ?? 15000;
    const ws = new WebSocket(wsUrl, {
      perMessageDeflate: false,
      maxPayload: 256 * 1024 * 1024, // 256MB for large screenshots/DOMSnapshots
    });

    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        ws.terminate();
        reject(new FlashError('CDP_TIMEOUT', `Timed out connecting to CDP endpoint: ${wsUrl}`));
      }, timeoutMs);

      ws.once('open', () => {
        clearTimeout(timer);
        resolve();
      });
      ws.once('error', (err) => {
        clearTimeout(timer);
        reject(new FlashError('BROWSER_DISCONNECTED', `Failed to connect to CDP: ${err.message}`, { cause: err }));
      });
    });

    return new CdpClient(ws, timeoutMs, options.logger);
  }

  get isClosed(): boolean {
    return this.closed;
  }

  setDefaultTimeout(ms: number): void {
    this.defaultTimeoutMs = ms;
  }

  send<T = Record<string, unknown>>(
    method: string,
    params?: Record<string, unknown>,
    sessionId?: string,
    timeoutMs?: number,
  ): Promise<T> {
    if (this.closed || this.ws.readyState !== WebSocket.OPEN) {
      return Promise.reject(new FlashError('BROWSER_DISCONNECTED', `CDP disconnected before sending ${method}`));
    }

    const id = this.nextId++;
    this.commandCount += 1;
    const limit = timeoutMs ?? this.defaultTimeoutMs;
    const payload: Record<string, unknown> = { id, method };
    if (params && Object.keys(params).length > 0) payload.params = params;
    if (sessionId) payload.sessionId = sessionId;

    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(
          new FlashError('CDP_TIMEOUT', `CDP command "${method}" timed out after ${limit}ms`, {
            recoverable: true,
            details: { method, sessionId, timeoutMs: limit },
          }),
        );
      }, limit);

      this.pending.set(id, {
        method,
        sessionId,
        resolve: resolve as (v: unknown) => void,
        reject,
        timer,
      });

      this.ws.send(JSON.stringify(payload), (err) => {
        if (err) {
          clearTimeout(timer);
          this.pending.delete(id);
          reject(new FlashError('CDP_ERROR', `Failed to send CDP command ${method}: ${err.message}`, { cause: err }));
        }
      });
    });
  }

  session(sessionId: string): CdpSession {
    return {
      sessionId,
      send: <T = Record<string, unknown>>(
        method: string,
        params?: Record<string, unknown>,
        timeoutMs?: number,
      ) => this.send<T>(method, params, sessionId, timeoutMs),
      on: (method, handler) =>
        this.on(method, (params, sid) => {
          if (sid === sessionId) handler(params);
        }),
      detach: async () => {
        try {
          await this.send('Target.detachFromTarget', { sessionId }, undefined, 3000);
        } catch {
          // target may already be gone
        }
      },
    };
  }

  on(method: string, handler: CdpEventHandler): () => void {
    let set = this.eventListeners.get(method);
    if (!set) {
      set = new Set();
      this.eventListeners.set(method, set);
    }
    set.add(handler);
    return () => {
      set?.delete(handler);
    };
  }

  onClose(handler: () => void): () => void {
    this.closeListeners.add(handler);
    return () => {
      this.closeListeners.delete(handler);
    };
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.handleClose('CDP client closed');
    try {
      if (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING) {
        this.ws.close();
      }
    } catch {
      // ignore
    }
  }

  private handleMessage(raw: WebSocket.RawData): void {
    let msg: {
      id?: number;
      result?: unknown;
      error?: { code?: number; message?: string; data?: unknown };
      method?: string;
      params?: Record<string, unknown>;
      sessionId?: string;
    };
    try {
      msg = JSON.parse(typeof raw === 'string' ? raw : raw.toString('utf8'));
    } catch (err) {
      this.logger?.warn('Malformed CDP frame', { error: (err as Error).message });
      return;
    }

    if (typeof msg.id === 'number') {
      const pending = this.pending.get(msg.id);
      if (!pending) return;
      this.pending.delete(msg.id);
      clearTimeout(pending.timer);
      if (msg.error) {
        pending.reject(
          new FlashError('CDP_ERROR', `${pending.method}: ${msg.error.message ?? 'Unknown CDP error'}`, {
            details: { method: pending.method, cdpCode: msg.error.code, data: msg.error.data },
            recoverable: true,
          }),
        );
      } else {
        pending.resolve(msg.result ?? {});
      }
      return;
    }

    if (msg.method) {
      const handlers = this.eventListeners.get(msg.method);
      if (handlers && handlers.size > 0) {
        const params = msg.params ?? {};
        for (const h of handlers) {
          try {
            h(params, msg.sessionId);
          } catch (err) {
            this.logger?.warn(`CDP event handler error for ${msg.method}`, {
              error: (err as Error).message,
            });
          }
        }
      }
    }
  }

  private handleClose(reason: string): void {
    if (this.closed) return;
    this.closed = true;
    for (const [, p] of this.pending) {
      clearTimeout(p.timer);
      p.reject(new FlashError('BROWSER_DISCONNECTED', `${reason} (pending: ${p.method})`));
    }
    this.pending.clear();
    for (const cb of this.closeListeners) {
      try {
        cb();
      } catch {
        // ignore
      }
    }
  }
}
