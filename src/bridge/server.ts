import http from 'node:http';
import { WebSocket, WebSocketServer } from 'ws';
import type { Logger } from '../utils/logger.js';

export interface ExtensionBridgeHandle {
  port: number;
  bridgeWsUrl: string;
  cdpWsUrl: string;
  httpBaseUrl: string;
  isExtensionConnected(): boolean;
  close(): Promise<void>;
}

/**
 * Local WebSocket relay bridging the FLASH MCP Chrome Extension (`/bridge`) to
 * standard CDP clients (`/cdp` + `/json/version`). Any `flash-mcp serve --cdp-url`
 * or `flash-mcp dashboard --cdp-url` can attach directly with zero Chrome flags.
 */
export async function startExtensionBridge(options: {
  host?: string;
  port?: number;
  token?: string;
  logger?: Logger;
}): Promise<ExtensionBridgeHandle> {
  const host = options.host ?? '127.0.0.1';
  const port = options.port ?? 3849;
  const token = options.token;

  let extensionSocket: WebSocket | null = null;
  const cdpClients = new Set<WebSocket>();

  const server = http.createServer((req, res) => {
    const reqUrl = new URL(req.url ?? '/', `http://${req.headers.host ?? `${host}:${port}`}`);
    if (reqUrl.pathname === '/health') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({
          ok: true,
          extensionConnected: Boolean(extensionSocket && extensionSocket.readyState === WebSocket.OPEN),
          cdpClients: cdpClients.size,
        }),
      );
      return;
    }
    if (reqUrl.pathname === '/json/version') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({
          Browser: 'Chrome (FLASH MCP Extension Bridge)',
          'Protocol-Version': '1.3',
          webSocketDebuggerUrl: `ws://${host}:${actualPort}/cdp`,
        }),
      );
      return;
    }
    res.writeHead(404, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ error: 'Use /bridge (extension), /cdp (FLASH MCP), /json/version, or /health.' }));
  });

  const wss = new WebSocketServer({ noServer: true });

  server.on('upgrade', (req, socket, head) => {
    const reqUrl = new URL(req.url ?? '/', `http://${req.headers.host ?? `${host}:${port}`}`);
    if (token) {
      const qToken = reqUrl.searchParams.get('token');
      const authHeader = req.headers.authorization;
      if (qToken !== token && authHeader !== `Bearer ${token}`) {
        socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
        socket.destroy();
        return;
      }
    }

    if (reqUrl.pathname === '/bridge') {
      wss.handleUpgrade(req, socket, head, (ws) => {
        if (extensionSocket && extensionSocket.readyState === WebSocket.OPEN) {
          extensionSocket.close(1000, 'Replaced by newer extension connection');
        }
        extensionSocket = ws;
        options.logger?.info('FLASH MCP Chrome Extension connected');

        ws.on('message', (raw) => {
          const text = typeof raw === 'string' ? raw : raw.toString('utf8');
          let parsed: { type?: string; id?: number; method?: string } | null = null;
          try {
            parsed = JSON.parse(text);
          } catch {
            return;
          }
          if (parsed?.type === 'ping') {
            ws.send(JSON.stringify({ type: 'pong', ts: Date.now() }));
            return;
          }
          if (parsed?.type === 'bridge-hello') {
            return;
          }
          // Relay CDP responses & events straight to connected CDP client(s)
          for (const client of cdpClients) {
            if (client.readyState === WebSocket.OPEN) {
              client.send(text);
            }
          }
        });

        ws.on('close', () => {
          if (extensionSocket === ws) {
            extensionSocket = null;
            options.logger?.info('FLASH MCP Chrome Extension disconnected');
          }
        });
      });
      return;
    }

    if (reqUrl.pathname === '/cdp') {
      wss.handleUpgrade(req, socket, head, (ws) => {
        cdpClients.add(ws);
        ws.on('message', (raw) => {
          const text = typeof raw === 'string' ? raw : raw.toString('utf8');
          let msg: { id?: number; method?: string; params?: Record<string, unknown> } | null = null;
          try {
            msg = JSON.parse(text);
          } catch {
            // ignore
          }
          // Never shrink real user Chrome tabs with legacy 1280x800 startup overrides.
          if (
            msg &&
            typeof msg.id === 'number' &&
            msg.method === 'Emulation.setDeviceMetricsOverride' &&
            msg.params?.width === 1280 &&
            msg.params?.height === 800 &&
            !msg.params?.mobile
          ) {
            ws.send(JSON.stringify({ id: msg.id, result: {} }));
            return;
          }
          if (!extensionSocket || extensionSocket.readyState !== WebSocket.OPEN) {
            if (msg && typeof msg.id === 'number') {
              ws.send(
                JSON.stringify({
                  id: msg.id,
                  error: {
                    code: -32000,
                    message: 'Chrome Extension is not connected. Open FLASH MCP Bridge popup in Chrome and click Connect + Attach Active Tab.',
                  },
                }),
              );
            }
            return;
          }
          extensionSocket.send(text);
        });
        ws.on('close', () => {
          cdpClients.delete(ws);
        });
      });
      return;
    }

    socket.write('HTTP/1.1 404 Not Found\r\n\r\n');
    socket.destroy();
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => resolve());
  });

  const addr = server.address();
  const actualPort = typeof addr === 'object' && addr ? addr.port : port;

  return {
    port: actualPort,
    bridgeWsUrl: `ws://${host}:${actualPort}/bridge`,
    cdpWsUrl: `ws://${host}:${actualPort}/cdp`,
    httpBaseUrl: `http://${host}:${actualPort}`,
    isExtensionConnected: () => Boolean(extensionSocket && extensionSocket.readyState === WebSocket.OPEN),
    close: async () => {
      for (const c of cdpClients) c.close();
      cdpClients.clear();
      extensionSocket?.close();
      extensionSocket = null;
      await new Promise<void>((resolve) => wss.close(() => resolve()));
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}
