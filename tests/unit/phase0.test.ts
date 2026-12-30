import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { WebSocketServer } from 'ws';
import { ensureExtensionBridgeRunning } from '../../src/bridge/server.js';
import { atomicWriteJson, loadConfig } from '../../src/config/loader.js';
import { watchConfigFile } from '../../src/config/watcher.js';
import { CdpClient } from '../../src/engine/cdp-client.js';
import { FlashRuntime } from '../../src/mcp/runtime.js';
import { createLogger } from '../../src/utils/logger.js';

describe('Phase 0 — Reliability, Config Provenance & Auto-Bridge', () => {
  it('allows CdpClient.connect(url) with a single argument', async () => {
    const wss = new WebSocketServer({ port: 0, host: '127.0.0.1' });
    await new Promise<void>((r) => wss.once('listening', () => r()));
    const addr = wss.address() as { port: number };
    wss.on('connection', (ws) => {
      ws.on('message', (raw) => {
        const msg = JSON.parse(raw.toString());
        ws.send(JSON.stringify({ id: msg.id, result: { ok: true } }));
      });
    });

    const client = await CdpClient.connect(`ws://127.0.0.1:${addr.port}`);
    try {
      const res = await client.send<{ ok: boolean }>('Test.ping');
      expect(res.ok).toBe(true);
    } finally {
      await client.close();
      await new Promise<void>((r) => wss.close(() => r()));
    }
  });

  it('separates persistedConfig from env/CLI overrides so saves never clobber disk mode', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flash-p0-'));
    const cfgPath = path.join(tmpDir, 'flash-mcp.config.json');
    try {
      atomicWriteJson(cfgPath, {
        browser: { mode: 'auto', viewport: { width: 1920, height: 1080, deviceScaleFactor: 1 } },
        performance: { profile: 'balanced', visualCursor: true },
      });

      const loaded = loadConfig({
        ignoreFiles: true,
        configPath: cfgPath,
        env: { FLASH_MCP_BROWSER_MODE: 'launch' },
        overrides: { browser: { headless: false } },
      });
      expect(loaded.config.browser.mode).toBe('launch');
      expect(loaded.config.browser.headless).toBe(false);
      expect(loaded.persistedConfig.browser.mode).toBe('auto');
      expect(loaded.envKeys).toContain('browser.mode');
      expect(loaded.overrideKeys).toContain('browser.headless');

      const rt = new FlashRuntime(loaded.config, createLogger({ level: 'silent' }));
      rt.setConfigProvenance(loaded);
      await rt.savePersistedConfig(cfgPath, { performance: { visualCursor: false } });

      const onDisk = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
      expect(onDisk.browser.mode).toBe('auto');
      expect(onDisk.performance.visualCursor).toBe(false);
      await rt.shutdown();
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('keeps watching config file across multiple atomic temp+rename writes', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flash-watch-'));
    const cfgPath = path.join(tmpDir, 'cfg.json');
    atomicWriteJson(cfgPath, { v: 0 });
    let hits = 0;
    const w = watchConfigFile(cfgPath, () => { hits += 1; }, createLogger({ level: 'silent' }), 40);
    try {
      for (let i = 1; i <= 3; i++) {
        await new Promise((r) => setTimeout(r, 120));
        atomicWriteJson(cfgPath, { v: i });
      }
      await new Promise((r) => setTimeout(r, 200));
      expect(hits).toBeGreaterThanOrEqual(2);
    } finally {
      w.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('auto-starts bridge when port is free and silently reuses it when already running', async () => {
    // Pick a free ephemeral port cleanly
    const first = await ensureExtensionBridgeRunning({ port: 0, logger: createLogger({ level: 'silent' }) });
    const port = Number(new URL(first.httpBaseUrl).port);
    try {
      expect(first.reused).toBe(false);
      const second = await ensureExtensionBridgeRunning({ port, logger: createLogger({ level: 'silent' }) });
      expect(second.reused).toBe(true);
      await second.close();
    } finally {
      await first.close();
    }
  });
});
