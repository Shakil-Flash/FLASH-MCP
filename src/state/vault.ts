import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { winInputHelper } from '../actions/win-helper.js';
import type { FlashTab } from '../engine/tab.js';
import { FlashError } from '../utils/errors.js';
import {
  clearCookies,
  clearWebStorage,
  getCookies,
  getWebStorage,
  setCookie,
  setWebStorage,
  type CookieParam,
  type StorageCheckpoint,
} from './storage.js';

export interface VaultEnvelope {
  v: 1;
  alg: 'dpapi-current-user' | 'aes-256-gcm';
  name: string;
  origin: string;
  savedAt: number;
  cookieCount: number;
  localKeys: number;
  sessionKeys: number;
  iv?: string;
  tag?: string;
  ct: string;
}

export interface VaultEntryMeta {
  name: string;
  origin: string;
  alg: string;
  savedAt: number;
  cookieCount: number;
  localKeys: number;
  sessionKeys: number;
}

const DPAPI_ENTROPY = Buffer.from('flash-mcp-vault-v1', 'utf8').toString('base64');

function safeVaultName(name: string): string {
  const clean = name.trim().replace(/[^a-zA-Z0-9._-]/g, '_');
  if (!clean) throw new FlashError('INVALID_INPUT', 'Vault entry name cannot be empty');
  return clean;
}

export function defaultVaultDir(): string {
  return path.join(os.homedir(), '.flash-mcp', 'vault');
}

function loadOrCreateAesKey(vaultDir: string): Buffer {
  const envKey = process.env.FLASH_MCP_VAULT_KEY;
  if (envKey) {
    return crypto.createHash('sha256').update(envKey).digest();
  }
  const keyPath = path.join(vaultDir, '.vault.key');
  fs.mkdirSync(vaultDir, { recursive: true });
  if (fs.existsSync(keyPath)) {
    return Buffer.from(fs.readFileSync(keyPath, 'utf8').trim(), 'hex');
  }
  const key = crypto.randomBytes(32);
  fs.writeFileSync(keyPath, key.toString('hex'), { encoding: 'utf8', mode: 0o600 });
  return key;
}

export async function encryptCheckpoint(
  cp: StorageCheckpoint,
  vaultDir: string,
  options: { forceAes?: boolean } = {},
): Promise<VaultEnvelope> {
  let origin = '';
  try {
    origin = new URL(cp.url).origin;
  } catch {
    origin = cp.url;
  }
  const plaintext = Buffer.from(JSON.stringify(cp), 'utf8');
  const meta = {
    v: 1 as const,
    name: cp.name,
    origin,
    savedAt: cp.savedAt,
    cookieCount: cp.cookies.length,
    localKeys: Object.keys(cp.localStorage).length,
    sessionKeys: Object.keys(cp.sessionStorage).length,
  };

  if (process.platform === 'win32' && !options.forceAes) {
    const res = await winInputHelper.call<{ dataB64: string }>('dpapi', {
      action: 'protect',
      dataB64: plaintext.toString('base64'),
      entropyB64: DPAPI_ENTROPY,
    });
    return { ...meta, alg: 'dpapi-current-user', ct: res.dataB64 };
  }

  const key = loadOrCreateAesKey(vaultDir);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const enc = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const tag = cipher.getAuthTag();
  return {
    ...meta,
    alg: 'aes-256-gcm',
    iv: iv.toString('base64'),
    tag: tag.toString('base64'),
    ct: enc.toString('base64'),
  };
}

export async function decryptCheckpoint(env: VaultEnvelope, vaultDir: string): Promise<StorageCheckpoint> {
  if (env.alg === 'dpapi-current-user') {
    const res = await winInputHelper.call<{ dataB64: string }>('dpapi', {
      action: 'unprotect',
      dataB64: env.ct,
      entropyB64: DPAPI_ENTROPY,
    });
    return JSON.parse(Buffer.from(res.dataB64, 'base64').toString('utf8')) as StorageCheckpoint;
  }
  const key = loadOrCreateAesKey(vaultDir);
  const iv = Buffer.from(env.iv ?? '', 'base64');
  const tag = Buffer.from(env.tag ?? '', 'base64');
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);
  const dec = Buffer.concat([decipher.update(Buffer.from(env.ct, 'base64')), decipher.final()]);
  return JSON.parse(dec.toString('utf8')) as StorageCheckpoint;
}

export async function saveVaultEntry(
  tab: FlashTab,
  name: string,
  vaultDir: string = defaultVaultDir(),
  options: { forceAes?: boolean } = {},
): Promise<VaultEntryMeta> {
  const safe = safeVaultName(name);
  const [cookies, localStorage, sessionStorage] = await Promise.all([
    getCookies(tab),
    getWebStorage(tab, 'local').catch(() => ({})),
    getWebStorage(tab, 'session').catch(() => ({})),
  ]);
  const cp: StorageCheckpoint = {
    name: safe,
    url: tab.url,
    cookies,
    localStorage,
    sessionStorage,
    savedAt: Date.now(),
  };
  const env = await encryptCheckpoint(cp, vaultDir, options);
  fs.mkdirSync(vaultDir, { recursive: true });
  fs.writeFileSync(path.join(vaultDir, `${safe}.enc.json`), `${JSON.stringify(env, null, 2)}\n`, {
    encoding: 'utf8',
    mode: 0o600,
  });
  return {
    name: env.name,
    origin: env.origin,
    alg: env.alg,
    savedAt: env.savedAt,
    cookieCount: env.cookieCount,
    localKeys: env.localKeys,
    sessionKeys: env.sessionKeys,
  };
}

export async function loadVaultEntry(
  tab: FlashTab,
  name: string,
  options: { vaultDir?: string; forceOrigin?: boolean } = {},
): Promise<VaultEntryMeta> {
  const vaultDir = options.vaultDir ?? defaultVaultDir();
  const safe = safeVaultName(name);
  const filePath = path.join(vaultDir, `${safe}.enc.json`);
  if (!fs.existsSync(filePath)) {
    throw new FlashError('STORAGE_ERROR', `Vault entry "${name}" not found`);
  }
  const env = JSON.parse(fs.readFileSync(filePath, 'utf8')) as VaultEnvelope;
  let currentOrigin = tab.url;
  try {
    currentOrigin = new URL(tab.url).origin;
  } catch {
    // leave raw
  }
  if (!options.forceOrigin && env.origin && currentOrigin && env.origin !== currentOrigin) {
    throw new FlashError(
      'SECURITY_BLOCKED',
      `Refusing to restore vault "${safe}" (origin ${env.origin}) onto mismatched origin ${currentOrigin}. Navigate there first or pass forceOrigin=true.`,
    );
  }

  const cp = await decryptCheckpoint(env, vaultDir);
  await clearCookies(tab);
  for (const c of cp.cookies) {
    await setCookie(tab, c as unknown as CookieParam).catch(() => undefined);
  }
  await clearWebStorage(tab, 'local').catch(() => undefined);
  await clearWebStorage(tab, 'session').catch(() => undefined);
  if (Object.keys(cp.localStorage).length > 0) await setWebStorage(tab, 'local', cp.localStorage).catch(() => undefined);
  if (Object.keys(cp.sessionStorage).length > 0) {
    await setWebStorage(tab, 'session', cp.sessionStorage).catch(() => undefined);
  }

  return {
    name: env.name,
    origin: env.origin,
    alg: env.alg,
    savedAt: env.savedAt,
    cookieCount: env.cookieCount,
    localKeys: env.localKeys,
    sessionKeys: env.sessionKeys,
  };
}

export function listVaultEntries(vaultDir: string = defaultVaultDir()): VaultEntryMeta[] {
  if (!fs.existsSync(vaultDir)) return [];
  const out: VaultEntryMeta[] = [];
  for (const f of fs.readdirSync(vaultDir).filter((x) => x.endsWith('.enc.json')).sort()) {
    try {
      const env = JSON.parse(fs.readFileSync(path.join(vaultDir, f), 'utf8')) as VaultEnvelope;
      out.push({
        name: env.name,
        origin: env.origin,
        alg: env.alg,
        savedAt: env.savedAt,
        cookieCount: env.cookieCount,
        localKeys: env.localKeys,
        sessionKeys: env.sessionKeys,
      });
    } catch {
      // skip corrupt file
    }
  }
  return out;
}

export function deleteVaultEntry(name: string, vaultDir: string = defaultVaultDir()): boolean {
  const filePath = path.join(vaultDir, `${safeVaultName(name)}.enc.json`);
  if (!fs.existsSync(filePath)) return false;
  fs.rmSync(filePath, { force: true });
  return true;
}
