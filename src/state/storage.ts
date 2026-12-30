import type { FlashTab } from '../engine/tab.js';
import { FlashError } from '../utils/errors.js';

export interface CookieParam {
  name: string;
  value: string;
  url?: string;
  domain?: string;
  path?: string;
  secure?: boolean;
  httpOnly?: boolean;
  sameSite?: 'Strict' | 'Lax' | 'None';
  expires?: number;
}

export interface StorageCheckpoint {
  name: string;
  url: string;
  cookies: Record<string, unknown>[];
  localStorage: Record<string, string>;
  sessionStorage: Record<string, string>;
  savedAt: number;
}

export class CheckpointStore {
  private map = new Map<string, StorageCheckpoint>();

  save(cp: StorageCheckpoint): void {
    this.map.set(cp.name, cp);
  }

  get(name: string): StorageCheckpoint | undefined {
    return this.map.get(name);
  }

  list(): Array<{ name: string; url: string; cookieCount: number; localKeys: number; sessionKeys: number; savedAt: number }> {
    return Array.from(this.map.values()).map((c) => ({
      name: c.name,
      url: c.url,
      cookieCount: c.cookies.length,
      localKeys: Object.keys(c.localStorage).length,
      sessionKeys: Object.keys(c.sessionStorage).length,
      savedAt: c.savedAt,
    }));
  }

  delete(name: string): boolean {
    return this.map.delete(name);
  }
}

export async function getCookies(tab: FlashTab, urls?: string[]): Promise<Record<string, unknown>[]> {
  const res = await tab.session.send<{ cookies: Record<string, unknown>[] }>(
    'Network.getCookies',
    urls && urls.length > 0 ? { urls } : undefined,
  );
  return res.cookies ?? [];
}

export async function setCookie(tab: FlashTab, cookie: CookieParam): Promise<void> {
  const params: Record<string, unknown> = { ...cookie };
  if (!params.url && !params.domain && tab.url.startsWith('http')) {
    params.url = tab.url;
  }
  const res = await tab.session.send<{ success: boolean }>('Network.setCookie', params);
  if (!res.success) {
    throw new FlashError('STORAGE_ERROR', `Failed to set cookie "${cookie.name}"`);
  }
}

export async function clearCookies(tab: FlashTab): Promise<void> {
  await tab.session.send('Network.clearBrowserCookies');
}

export async function getWebStorage(tab: FlashTab, kind: 'local' | 'session'): Promise<Record<string, string>> {
  const storeName = kind === 'local' ? 'localStorage' : 'sessionStorage';
  const res = await tab.session.send<{ result?: { value?: Record<string, string> } }>('Runtime.evaluate', {
    expression: `(() => {
      const s = window.${storeName};
      const out = {};
      for (let i = 0; i < s.length; i++) {
        const k = s.key(i);
        if (k !== null) out[k] = s.getItem(k);
      }
      return out;
    })()`,
    returnByValue: true,
  });
  return res.result?.value ?? {};
}

export async function setWebStorage(
  tab: FlashTab,
  kind: 'local' | 'session',
  entries: Record<string, string>,
): Promise<void> {
  const storeName = kind === 'local' ? 'localStorage' : 'sessionStorage';
  await tab.session.send('Runtime.evaluate', {
    expression: `((entries) => {
      const s = window.${storeName};
      for (const [k, v] of Object.entries(entries)) s.setItem(k, String(v));
    })(${JSON.stringify(entries)})`,
    returnByValue: true,
  });
}

export async function clearWebStorage(tab: FlashTab, kind: 'local' | 'session'): Promise<void> {
  const storeName = kind === 'local' ? 'localStorage' : 'sessionStorage';
  await tab.session.send('Runtime.evaluate', { expression: `window.${storeName}.clear()` });
}

export async function saveCheckpoint(tab: FlashTab, store: CheckpointStore, name: string): Promise<StorageCheckpoint> {
  const [cookies, localStorage, sessionStorage] = await Promise.all([
    getCookies(tab),
    getWebStorage(tab, 'local').catch(() => ({})),
    getWebStorage(tab, 'session').catch(() => ({})),
  ]);
  const cp: StorageCheckpoint = {
    name,
    url: tab.url,
    cookies,
    localStorage,
    sessionStorage,
    savedAt: Date.now(),
  };
  store.save(cp);
  return cp;
}

export async function restoreCheckpoint(
  tab: FlashTab,
  store: CheckpointStore,
  name: string,
): Promise<StorageCheckpoint> {
  const cp = store.get(name);
  if (!cp) {
    throw new FlashError('STORAGE_ERROR', `Checkpoint "${name}" not found`);
  }
  await clearCookies(tab);
  for (const c of cp.cookies) {
    await tab.session
      .send('Network.setCookie', {
        name: c.name,
        value: c.value,
        domain: c.domain,
        path: c.path,
        secure: c.secure,
        httpOnly: c.httpOnly,
        sameSite: c.sameSite,
        expires: c.expires,
      })
      .catch(() => undefined);
  }
  if (tab.url.startsWith('http')) {
    await clearWebStorage(tab, 'local').catch(() => undefined);
    await clearWebStorage(tab, 'session').catch(() => undefined);
    await setWebStorage(tab, 'local', cp.localStorage).catch(() => undefined);
    await setWebStorage(tab, 'session', cp.sessionStorage).catch(() => undefined);
  }
  return cp;
}
