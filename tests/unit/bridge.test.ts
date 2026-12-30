import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { startExtensionBridge } from '../../src/bridge/server.js';
import { CdpClient } from '../../src/engine/cdp-client.js';
import { createLogger } from '../../src/utils/logger.js';

describe('Chrome Extension Bridge & MV3 Manifest', () => {
  it('ships valid MV3 manifest, icons, background worker, and popup', () => {
    const extDir = path.resolve('extension');
    const manifest = JSON.parse(fs.readFileSync(path.join(extDir, 'manifest.json'), 'utf8'));
    expect(manifest.manifest_version).toBe(3);
    expect(manifest.permissions).toContain('debugger');
    expect(fs.existsSync(path.join(extDir, manifest.background.service_worker))).toBe(true);
    expect(fs.existsSync(path.join(extDir, manifest.action.default_popup))).toBe(true);
    for (const p of Object.values(manifest.icons) as string[]) {
      expect(fs.statSync(path.join(extDir, p)).size).toBeGreaterThan(50);
    }
  });

  it('relays CDP commands and events cleanly between extension and CdpClient', async () => {
    const bridge = await startExtensionBridge({ port: 0, token: 'tok123' });
    let extWs: WebSocket | null = null;
    let cdp: CdpClient | null = null;
    try {
      // Unauthenticated WS rejected
      await new Promise<void>((resolve) => {
        const bad = new WebSocket(bridge.bridgeWsUrl);
        bad.on('unexpected-response', (_req, res) => {
          expect(res.statusCode).toBe(401);
          resolve();
        });
        bad.on('error', () => resolve());
      });

      // Simulated Chrome Extension connecting to /bridge
      extWs = new WebSocket(`${bridge.bridgeWsUrl}?token=tok123`);
      await new Promise<void>((resolve) => extWs!.once('open', () => resolve()));
      extWs.on('message', (raw) => {
        const msg = JSON.parse(raw.toString());
        if (msg.method === 'Browser.getVersion') {
          extWs!.send(JSON.stringify({ id: msg.id, result: { product: 'Chrome-Ext-Mock' } }));
          // Also emit a simulated debugger event
          extWs!.send(
            JSON.stringify({
              method: 'Page.frameNavigated',
              params: { frame: { id: 'f1', url: 'https://example.com/' } },
              sessionId: 'ext-tab-42',
            }),
          );
        }
      });

      // Standard /json/version endpoint
      const verRes = (await (await fetch(`${bridge.httpBaseUrl}/json/version`)).json()) as {
        webSocketDebuggerUrl: string;
      };
      expect(verRes.webSocketDebuggerUrl).toBe(bridge.cdpWsUrl);

      // Standard FLASH MCP CdpClient connecting to /cdp
      cdp = await CdpClient.connect(`${bridge.cdpWsUrl}?token=tok123`, {
        logger: createLogger({ level: 'silent' }),
      });
      const events: string[] = [];
      cdp.on('Page.frameNavigated', (p) => {
        const frame = p.frame as { url?: string };
        if (frame.url) events.push(frame.url);
      });

      const ver = await cdp.send<{ product: string }>('Browser.getVersion');
      expect(ver.product).toBe('Chrome-Ext-Mock');
      await new Promise((r) => setTimeout(r, 30));
      expect(events).toContain('https://example.com/');
    } finally {
      await cdp?.close();
      extWs?.close();
      await bridge.close();
    }
  });
});
