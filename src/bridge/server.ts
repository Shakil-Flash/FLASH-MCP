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

interface ExtConn {
  id: number;
  ws: WebSocket;
  tabCount: number;
  lastSeenAt: number;
}

/**
 * Local WebSocket relay bridging one or more FLASH MCP Chrome Extension
 * instances (`/bridge`) to standard CDP clients (`/cdp` + `/json/version`).
 * Supports multiple Chrome profiles concurrently without kicking each other.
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

  let nextConnId = 1;
  const extConns = new Map<number, ExtConn>();
  const targetOwner = new Map<string, number>();
  const sessionOwner = new Map<string, number>();
  const pendingOrigin = new Map<number, number>(); // cmdId -> extConnId
  const pendingClient = new Map<number, WebSocket>(); // cmdId -> cdpClientWs
  const cdpClients = new Set<WebSocket>();

  // Track aggregated Target.getTargets calls
  const getTargetsAgg = new Map<
    number,
    { client: WebSocket; remaining: number; targets: Record<string, unknown>[]; timer: NodeJS.Timeout }
  >();

  function openExtConns(): ExtConn[] {
    return Array.from(extConns.values()).filter((c) => c.ws.readyState === WebSocket.OPEN);
  }

  function pickPreferredExt(): ExtConn | null {
    const list = openExtConns();
    if (list.length === 0) return null;
    // Prefer the profile with attached tabs, otherwise most recently active
    list.sort((a, b) => b.tabCount - a.tabCount || b.lastSeenAt - a.lastSeenAt);
    return list[0];
  }

  const server = http.createServer((req, res) => {
    const reqUrl = new URL(req.url ?? '/', `http://${req.headers.host ?? `${host}:${port}`}`);
    if (reqUrl.pathname === '/health') {
      const count = openExtConns().length;
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({
          ok: true,
          extensionConnected: count > 0,
          extensionCount: count,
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
        const conn: ExtConn = {
          id: nextConnId++,
          ws,
          tabCount: 0,
          lastSeenAt: Date.now(),
        };
        extConns.set(conn.id, conn);
        options.logger?.info('FLASH MCP Chrome Extension connected', { connId: conn.id, total: extConns.size });

        ws.on('message', (raw) => {
          conn.lastSeenAt = Date.now();
          const text = typeof raw === 'string' ? raw : raw.toString('utf8');
          let parsed: {
            type?: string;
            id?: number;
            method?: string;
            result?: Record<string, unknown>;
            error?: unknown;
            tabs?: unknown[];
          } | null = null;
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
            conn.tabCount = Array.isArray(parsed.tabs) ? parsed.tabs.length : 0;
            return;
          }

          // Handle aggregated Target.getTargets replies
          if (typeof parsed?.id === 'number' && getTargetsAgg.has(parsed.id)) {
            const agg = getTargetsAgg.get(parsed.id)!;
            const list = (parsed.result?.targetInfos as Record<string, unknown>[]) ?? [];
            for (const t of list) {
              if (typeof t.targetId === 'string') targetOwner.set(t.targetId, conn.id);
              agg.targets.push(t);
            }
            agg.remaining -= 1;
            if (agg.remaining <= 0) {
              clearTimeout(agg.timer);
              getTargetsAgg.delete(parsed.id);
              if (agg.client.readyState === WebSocket.OPEN) {
                agg.client.send(JSON.stringify({ id: parsed.id, result: { targetInfos: agg.targets } }));
              }
            }
            return;
          }

          // Record ownership for newly created targets and attached sessions
          if (typeof parsed?.id === 'number') {
            const res = parsed.result;
            if (res && typeof res.targetId === 'string') targetOwner.set(res.targetId, conn.id);
            if (res && typeof res.sessionId === 'string') sessionOwner.set(res.sessionId, conn.id);
            pendingOrigin.delete(parsed.id);
            const targetClient = pendingClient.get(parsed.id);
            pendingClient.delete(parsed.id);
            if (targetClient && targetClient.readyState === WebSocket.OPEN) {
              targetClient.send(text);
              return;
            }
          }

          // Broadcast CDP events to connected CDP clients
          for (const client of cdpClients) {
            if (client.readyState === WebSocket.OPEN) {
              client.send(text);
            }
          }
        });

        ws.on('close', () => {
          extConns.delete(conn.id);
          for (const [tid, oid] of targetOwner) if (oid === conn.id) targetOwner.delete(tid);
          for (const [sid, oid] of sessionOwner) if (oid === conn.id) sessionOwner.delete(sid);
          options.logger?.info('FLASH MCP Chrome Extension disconnected', { connId: conn.id, total: extConns.size });
        });
      });
      return;
    }

    if (reqUrl.pathname === '/cdp') {
      wss.handleUpgrade(req, socket, head, (ws) => {
        cdpClients.add(ws);
        ws.on('message', (raw) => {
          const text = typeof raw === 'string' ? raw : raw.toString('utf8');
          let msg: { id?: number; method?: string; params?: Record<string, unknown>; sessionId?: string } | null = null;
          try {
            msg = JSON.parse(text);
          } catch {
            return;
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

          const list = openExtConns();
          if (list.length === 0) {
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

          // Aggregate Target.getTargets across all connected Chrome profiles
          if (msg && typeof msg.id === 'number' && msg.method === 'Target.getTargets' && list.length > 1) {
            const reqId = msg.id;
            const timer = setTimeout(() => {
              const agg = getTargetsAgg.get(reqId);
              if (!agg) return;
              getTargetsAgg.delete(reqId);
              if (agg.client.readyState === WebSocket.OPEN) {
                agg.client.send(JSON.stringify({ id: reqId, result: { targetInfos: agg.targets } }));
              }
            }, 2500);
            getTargetsAgg.set(reqId, { client: ws, remaining: list.length, targets: [], timer });
            for (const c of list) c.ws.send(text);
            return;
          }

          // Route to owning Chrome profile by sessionId / targetId, else preferred
          let dest: ExtConn | undefined;
          if (msg?.sessionId && sessionOwner.has(msg.sessionId)) {
            dest = extConns.get(sessionOwner.get(msg.sessionId)!);
          } else if (typeof msg?.params?.targetId === 'string' && targetOwner.has(msg.params.targetId)) {
            dest = extConns.get(targetOwner.get(msg.params.targetId)!);
          }
          if (!dest || dest.ws.readyState !== WebSocket.OPEN) {
            dest = pickPreferredExt() ?? list[0];
          }

          if (msg && typeof msg.id === 'number') {
            pendingOrigin.set(msg.id, dest.id);
            pendingClient.set(msg.id, ws);
          }
          dest.ws.send(text);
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
    isExtensionConnected: () => openExtConns().length > 0,
    close: async () => {
      for (const agg of getTargetsAgg.values()) clearTimeout(agg.timer);
      getTargetsAgg.clear();
      for (const c of cdpClients) c.close();
      cdpClients.clear();
      for (const c of extConns.values()) c.ws.close();
      extConns.clear();
      await new Promise<void>((resolve) => wss.close(() => resolve()));
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}
