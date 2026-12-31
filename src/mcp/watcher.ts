import { executeOsNotify } from '../actions/os-notify.js';
import { executeOsWindow } from '../actions/os-window.js';

export type WatchKind = 'http_status' | 'http_text' | 'window_title';

export interface WatchSpec {
  id: string;
  name: string;
  kind: WatchKind;
  target: string; // URL for http_*, substring for window_title
  expected?: string; // text or status code (e.g. "200")
  intervalSec: number;
  notify: boolean;
  lastValue?: string;
  lastCheckedAt?: number;
  triggered: boolean;
  triggeredAt?: number;
}

export class WatchManager {
  private watches = new Map<string, WatchSpec>();
  private timers = new Map<string, NodeJS.Timeout>();
  private nextId = 1;

  create(spec: Omit<WatchSpec, 'id' | 'triggered'>): WatchSpec {
    const id = `w${this.nextId++}`;
    const full: WatchSpec = {
      ...spec,
      id,
      intervalSec: Math.max(5, Math.min(3600, Math.round(spec.intervalSec || 30))),
      triggered: false,
    };
    this.watches.set(id, full);
    const timer = setInterval(() => {
      void this.check(id).catch(() => undefined);
    }, full.intervalSec * 1000);
    timer.unref?.();
    this.timers.set(id, timer);
    return full;
  }

  list(): WatchSpec[] {
    return Array.from(this.watches.values());
  }

  remove(id: string): boolean {
    const timer = this.timers.get(id);
    if (timer) {
      clearInterval(timer);
      this.timers.delete(id);
    }
    return this.watches.delete(id);
  }

  clearAll(): void {
    for (const t of this.timers.values()) clearInterval(t);
    this.timers.clear();
    this.watches.clear();
  }

  async check(id: string): Promise<WatchSpec | null> {
    const w = this.watches.get(id);
    if (!w) return null;
    w.lastCheckedAt = Date.now();
    let matched = false;
    let value = '';

    if (w.kind === 'http_status' || w.kind === 'http_text') {
      try {
        const res = await fetch(w.target, { signal: AbortSignal.timeout(8000) });
        if (w.kind === 'http_status') {
          value = String(res.status);
          matched = w.expected ? value === w.expected : res.status >= 200 && res.status < 400;
        } else {
          const text = (await res.text()).slice(0, 50000);
          value = `${res.status} (${text.length} chars)`;
          matched = Boolean(w.expected && text.toLowerCase().includes(w.expected.toLowerCase()));
        }
      } catch (err) {
        value = `ERR: ${(err as Error).message}`;
      }
    } else if (w.kind === 'window_title') {
      try {
        const res = await executeOsWindow({ action: 'list' });
        const wins = (res.windows as Array<{ title?: string }>) ?? [];
        const needle = w.target.toLowerCase();
        const hit = wins.find((win) => (win.title ?? '').toLowerCase().includes(needle));
        value = hit?.title ?? '(not found)';
        matched = Boolean(hit);
      } catch (err) {
        value = `ERR: ${(err as Error).message}`;
      }
    }

    w.lastValue = value;
    if (matched && !w.triggered) {
      w.triggered = true;
      w.triggeredAt = Date.now();
      if (w.notify && process.platform === 'win32') {
        await executeOsNotify({ title: `FLASH Watch: ${w.name}`, message: `Matched: ${value}` }).catch(() => undefined);
      }
    }
    return w;
  }
}
