import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { FlashError } from '../utils/errors.js';

export interface FbmConfig {
  host: string;
  port: number;
  token: string;
}

export interface FbmStatus {
  ok: boolean;
  port: number;
  extensionConnected: boolean;
  connectedClients?: number;
  extensionInfo?: Record<string, unknown> | null;
}

/**
 * Discovers the running `fast-browser-mcp` bridge configuration (default
 * `127.0.0.1:19222` + token in `~/.fast-browser-mcp/token` or
 * `extension/bridge-config.json`). Never logs or exposes the token.
 */
export function loadFbmConfig(): FbmConfig {
  const host = '127.0.0.1';
  const envPort = Number(process.env.FBM_PORT || '0');
  const dataDir = process.env.FBM_DATA_DIR || path.join(os.homedir(), '.fast-browser-mcp');
  const tokenPath = path.join(dataDir, 'token');

  if (fs.existsSync(tokenPath)) {
    const token = fs.readFileSync(tokenPath, 'utf8').trim();
    if (token.length >= 16) {
      return { host, port: envPort > 0 ? envPort : 19222, token };
    }
  }

  // Fallback: read bridge-config.json next to sibling fast-browser-mcp folder
  const fallbackCfg = path.resolve(process.cwd(), '..', 'fast-browser-mcp', 'extension', 'bridge-config.json');
  if (fs.existsSync(fallbackCfg)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(fallbackCfg, 'utf8')) as {
        host?: string;
        port?: number;
        token?: string;
      };
      if (parsed.token && parsed.token.length >= 16) {
        return {
          host: parsed.host || host,
          port: envPort > 0 ? envPort : Number(parsed.port || 19222),
          token: parsed.token.trim(),
        };
      }
    } catch {
      // fall through
    }
  }

  throw new FlashError(
    'CONFIG_ERROR',
    'Could not find fast-browser-mcp bridge token (~/.fast-browser-mcp/token or ../fast-browser-mcp/extension/bridge-config.json).',
    {
      hint: 'Ensure fast-browser-mcp is installed and its bridge service is running on port 19222.',
    },
  );
}

/**
 * Lightweight client allowing FLASH MCP to control the user's already-open,
 * logged-in Chrome tabs through a live `fast-browser-mcp` v2 bridge.
 */
export class FbmClient {
  private cachedConfig: FbmConfig | null = null;

  private getConfig(): FbmConfig {
    if (!this.cachedConfig) {
      this.cachedConfig = loadFbmConfig();
    }
    return this.cachedConfig;
  }

  async getStatus(timeoutMs = 2500): Promise<FbmStatus> {
    const cfg = this.getConfig();
    const res = await fetch(`http://${cfg.host}:${cfg.port}/status`, {
      headers: { Authorization: `Bearer ${cfg.token}` },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) {
      throw new FlashError('BROWSER_DISCONNECTED', `fast-browser-mcp /status returned HTTP ${res.status}`);
    }
    return (await res.json()) as FbmStatus;
  }

  async call<T = unknown>(
    method: string,
    params: Record<string, unknown> = {},
    timeoutMs = 30000,
  ): Promise<T> {
    const cfg = this.getConfig();
    const res = await fetch(`http://${cfg.host}:${cfg.port}/rpc`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${cfg.token}`,
      },
      body: JSON.stringify({ method, params, timeoutMs }),
      signal: AbortSignal.timeout(timeoutMs + 2500),
    });

    if (!res.ok) {
      throw new FlashError('BROWSER_DISCONNECTED', `fast-browser-mcp /rpc returned HTTP ${res.status}`);
    }
    const payload = (await res.json()) as { ok: boolean; result?: T; error?: string };
    if (!payload.ok) {
      throw new FlashError('ACTION_FAILED', payload.error || 'fast-browser-mcp RPC failed');
    }
    return payload.result as T;
  }
}
