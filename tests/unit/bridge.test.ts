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

  it('aggregates multiple profiles, prioritizes attached tabs, isolates client IDs, and fails fast on disconnect', async () => {
    const bridge = await startExtensionBridge({ port: 0 });
    const extA = new WebSocket(bridge.bridgeWsUrl);
    const extB = new WebSocket(bridge.bridgeWsUrl);
    const cdp1 = new WebSocket(bridge.cdpWsUrl);
    const cdp2 = new WebSocket(bridge.cdpWsUrl);

    try {
      await Promise.all([
        new Promise<void>((r) => extA.once('open', () => r())),
        new Promise<void>((r) => extB.once('open', () => r())),
        new Promise<void>((r) => cdp1.once('open', () => r())),
        new Promise<void>((r) => cdp2.once('open', () => r())),
      ]);

      // Profile A has 0 attached tabs; Profile B updates via bridge-state to 1 attached tab
      extA.send(JSON.stringify({ type: 'bridge-hello', tabs: [] }));
      extB.send(JSON.stringify({ type: 'bridge-hello', tabs: [] }));
      extB.send(
        JSON.stringify({
          type: 'bridge-state',
          tabs: [{ targetId: 'ext-target-2', sessionId: 'ext-tab-2', url: 'https://b.test/', title: 'B' }],
        }),
      );

      extA.on('message', (raw) => {
        const msg = JSON.parse(raw.toString());
        if (msg.method === 'Target.getTargets') {
          extA.send(
            JSON.stringify({
              id: msg.id,
              result: {
                targetInfos: [{ targetId: 'ext-target-1', type: 'page', url: 'https://a.test/', attached: false }],
              },
            }),
          );
        } else if (msg.method === 'Test.echo') {
          extA.send(JSON.stringify({ id: msg.id, result: { from: 'A', tag: msg.params.tag } }));
        }
      });

      extB.on('message', (raw) => {
        const msg = JSON.parse(raw.toString());
        if (msg.method === 'Target.getTargets') {
          extB.send(
            JSON.stringify({
              id: msg.id,
              result: {
                targetInfos: [{ targetId: 'ext-target-2', type: 'page', url: 'https://b.test/', attached: true }],
              },
            }),
          );
        } else if (msg.method === 'Test.echo') {
          setTimeout(() => {
            extB.send(JSON.stringify({ id: msg.id, result: { from: 'B', tag: msg.params.tag } }));
          }, 25);
        } else if (msg.method === 'Test.hang') {
          // Disconnect mid-command to verify fail-fast error
          setTimeout(() => extB.close(), 20);
        }
      });

      const waitMsg = (ws: WebSocket) =>
        new Promise<Record<string, unknown>>((resolve) => {
          ws.once('message', (raw) => resolve(JSON.parse(raw.toString())));
        });

      // 1. Target.getTargets aggregates both profiles and sorts attached:true first
      const aggPromise = waitMsg(cdp1);
      cdp1.send(JSON.stringify({ id: 1, method: 'Target.getTargets' }));
      const agg = (await aggPromise) as { id: number; result: { targetInfos: Array<{ targetId: string; attached: boolean }> } };
      expect(agg.id).toBe(1);
      expect(agg.result.targetInfos).toHaveLength(2);
      expect(agg.result.targetInfos[0].targetId).toBe('ext-target-2');
      expect(agg.result.targetInfos[0].attached).toBe(true);

      // 2. Concurrent colliding id=1 across two CDP clients route cleanly back to original senders
      const p1 = waitMsg(cdp1);
      const p2 = waitMsg(cdp2);
      cdp1.send(JSON.stringify({ id: 1, method: 'Test.echo', sessionId: 'ext-tab-2', params: { tag: 'one' } }));
      cdp2.send(JSON.stringify({ id: 1, method: 'Test.echo', params: { targetId: 'ext-target-1', tag: 'two' } }));
      const [r1, r2] = (await Promise.all([p1, p2])) as Array<{ id: number; result: { from: string; tag: string } }>;
      expect(r1).toEqual({ id: 1, result: { from: 'B', tag: 'one' } });
      expect(r2).toEqual({ id: 1, result: { from: 'A', tag: 'two' } });

      // 3. Extension disconnecting mid-command fails fast instead of hanging
      const errPromise = waitMsg(cdp1);
      cdp1.send(JSON.stringify({ id: 9, method: 'Test.hang', sessionId: 'ext-tab-2' }));
      const errRes = (await errPromise) as { id: number; error?: { message: string } };
      expect(errRes.id).toBe(9);
      expect(errRes.error?.message).toMatch(/disconnected mid-command/i);
    } finally {
      cdp1.close();
      cdp2.close();
      extA.close();
      extB.close();
      await bridge.close();
    }
  });
});
