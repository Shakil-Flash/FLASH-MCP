import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { startExtensionBridge } from '../../src/bridge/server.js';
import type { StorageCheckpoint } from '../../src/state/storage.js';
import { decryptCheckpoint, encryptCheckpoint } from '../../src/state/vault.js';

describe('Phase 4 — Extension Recorder & Encrypted Session Vault', () => {
  const sampleCp: StorageCheckpoint = {
    name: 'github-test',
    url: 'https://github.com/Shakil-Flash',
    cookies: [{ name: 'session_tok', value: 'SUPER_SECRET_VALUE_9876' }],
    localStorage: { theme: 'dark', apiKey: 'ANOTHER_SECRET_1234' },
    sessionStorage: { draft: 'hello' },
    savedAt: 1798667000000,
  };

  it('encrypts & decrypts checkpoints with AES-256-GCM without leaking plaintext', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flash-vault-'));
    try {
      const env = await encryptCheckpoint(sampleCp, tmpDir, { forceAes: true });
      expect(env.alg).toBe('aes-256-gcm');
      expect(env.origin).toBe('https://github.com');
      expect(JSON.stringify(env)).not.toContain('SUPER_SECRET_VALUE_9876');
      expect(JSON.stringify(env)).not.toContain('ANOTHER_SECRET_1234');

      const restored = await decryptCheckpoint(env, tmpDir);
      expect(restored).toEqual(sampleCp);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  if (process.platform === 'win32') {
    it('encrypts & decrypts checkpoints with Windows DPAPI CurrentUser scope', async () => {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flash-dpapi-'));
      try {
        const env = await encryptCheckpoint(sampleCp, tmpDir);
        expect(env.alg).toBe('dpapi-current-user');
        expect(JSON.stringify(env)).not.toContain('SUPER_SECRET_VALUE_9876');

        const restored = await decryptCheckpoint(env, tmpDir);
        expect(restored).toEqual(sampleCp);
      } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      }
    });
  }

  it('collects and clears recorded steps over bridge /recordings', async () => {
    const bridge = await startExtensionBridge({ port: 0 });
    const ext = new WebSocket(bridge.bridgeWsUrl);
    try {
      await new Promise<void>((r) => ext.once('open', () => r()));
      ext.send(JSON.stringify({ type: 'bridge-hello', protocolVersion: 2, browserBrand: 'Brave', profileLabel: 'RecTest', tabs: [] }));
      ext.send(JSON.stringify({ type: 'record-step', step: { op: 'fill', target: '#pw', value: '{{password}}', redacted: true } }));
      await new Promise((r) => setTimeout(r, 40));

      const rec = (await (await fetch(`${bridge.httpBaseUrl}/recordings`)).json()) as {
        count: number;
        steps: Array<{ op: string; value: string; redacted: boolean; browserBrand: string; profileLabel: string }>;
      };
      expect(rec.count).toBe(1);
      expect(rec.steps[0].value).toBe('{{password}}');
      expect(rec.steps[0].redacted).toBe(true);
      expect(rec.steps[0].browserBrand).toBe('Brave');

      const cleared = (await (await fetch(`${bridge.httpBaseUrl}/recordings?clear=1`)).json()) as { count: number };
      expect(cleared.count).toBe(0);
    } finally {
      ext.close();
      await bridge.close();
    }
  });
});
