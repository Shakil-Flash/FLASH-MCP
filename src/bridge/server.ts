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
  protocolVersion: number;
  browserBrand: string;
  profileLabel: string;
  capabilities: string[];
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
  let nextRelayId = 1;
  const extConns = new Map<number, ExtConn>();
  const targetOwner = new Map<string, number>();
  const sessionOwner = new Map<string, number>();
  const pendingCalls = new Map<number, { extId: number; client: WebSocket; origId: number }>();
  const cdpClients = new Set<WebSocket>();
  const recordedSteps: Array<Record<string, unknown>> = [];

  // Track aggregated Target.getTargets calls
  const getTargetsAgg = new Map<
    number,
    {
      client: WebSocket;
      origId: number;
      waitingExts: Set<number>;
      targets: Record<string, unknown>[];
      timer: NodeJS.Timeout;
    }
  >();

  function flushAgg(relayId: number): void {
    const agg = getTargetsAgg.get(relayId);
    if (!agg) return;
    clearTimeout(agg.timer);
    getTargetsAgg.delete(relayId);
    // Deduplicate and prefer attached:true tabs first
    const sorted = agg.targets.slice().sort((a, b) => Number(Boolean(b.attached)) - Number(Boolean(a.attached)));
    if (agg.client.readyState === WebSocket.OPEN) {
      agg.client.send(JSON.stringify({ id: agg.origId, result: { targetInfos: sorted } }));
    }
  }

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
      const open = openExtConns();
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({
          ok: true,
          protocolVersion: 2,
          extensionConnected: open.length > 0,
          extensionCount: open.length,
          cdpClients: cdpClients.size,
          extensions: open.map((c) => ({
            connId: c.id,
            browserBrand: c.browserBrand,
            profileLabel: c.profileLabel,
            tabCount: c.tabCount,
            protocolVersion: c.protocolVersion,
          })),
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
    if (reqUrl.pathname === '/recordings') {
      if (req.method === 'DELETE' || reqUrl.searchParams.get('clear') === '1') {
        recordedSteps.length = 0;
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: true, count: recordedSteps.length, steps: recordedSteps }));
      return;
    }
    res.writeHead(404, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ error: 'Use /bridge (extension), /cdp (FLASH MCP), /json/version, /recordings, or /health.' }));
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
          protocolVersion: 1,
          browserBrand: 'Chrome',
          profileLabel: 'Default',
          capabilities: ['cdp-1.3'],
        };
        conn.profileLabel = `Profile #${conn.id}`;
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
            protocolVersion?: number;
            browserBrand?: string;
            profileLabel?: string;
            capabilities?: string[];
            step?: Record<string, unknown>;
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
          if (parsed?.type === 'record-step' && parsed.step) {
            recordedSteps.push({
              ...parsed.step,
              browserBrand: conn.browserBrand,
              profileLabel: conn.profileLabel,
            });
            while (recordedSteps.length > 300) recordedSteps.shift();
            return;
          }
          if (parsed?.type === 'bridge-hello' || parsed?.type === 'bridge-state') {
            if (typeof parsed.protocolVersion === 'number') conn.protocolVersion = parsed.protocolVersion;
            if (typeof parsed.browserBrand === 'string' && parsed.browserBrand.trim()) {
              conn.browserBrand = parsed.browserBrand.trim();
            }
            if (typeof parsed.profileLabel === 'string' && parsed.profileLabel.trim()) {
              conn.profileLabel = parsed.profileLabel.trim();
            }
            if (Array.isArray(parsed.capabilities)) conn.capabilities = parsed.capabilities.map(String);
            conn.tabCount = Array.isArray(parsed.tabs) ? parsed.tabs.length : 0;
            if (Array.isArray(parsed.tabs)) {
              for (const t of parsed.tabs as Array<{ targetId?: string; sessionId?: string }>) {
                if (typeof t?.targetId === 'string') targetOwner.set(t.targetId, conn.id);
                if (typeof t?.sessionId === 'string') sessionOwner.set(t.sessionId, conn.id);
              }
            }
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
            agg.waitingExts.delete(conn.id);
            if (agg.waitingExts.size === 0) {
              flushAgg(parsed.id);
            }
            return;
          }

          // Record ownership for newly created targets and attached sessions
          if (typeof parsed?.id === 'number') {
            const res = parsed.result;
            if (res && typeof res.targetId === 'string') targetOwner.set(res.targetId, conn.id);
            if (res && typeof res.sessionId === 'string') {
              sessionOwner.set(res.sessionId, conn.id);
              conn.tabCount = Math.max(conn.tabCount, Array.from(sessionOwner.values()).filter((id) => id === conn.id).length);
            }
            const pending = pendingCalls.get(parsed.id);
            if (pending) {
              pendingCalls.delete(parsed.id);
              if (pending.client.readyState === WebSocket.OPEN) {
                pending.client.send(JSON.stringify({ ...parsed, id: pending.origId }));
              }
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
          // Fail fast any in-flight commands targeting this disconnected extension
          for (const [relayId, pending] of pendingCalls) {
            if (pending.extId === conn.id) {
              pendingCalls.delete(relayId);
              if (pending.client.readyState === WebSocket.OPEN) {
                pending.client.send(
                  JSON.stringify({
                    id: pending.origId,
                    error: { code: -32000, message: 'Chrome Extension disconnected mid-command.' },
                  }),
                );
              }
            }
          }
          // Release any aggregated Target.getTargets waiting on this extension
          for (const [relayId, agg] of Array.from(getTargetsAgg.entries())) {
            if (agg.waitingExts.delete(conn.id) && agg.waitingExts.size === 0) {
              flushAgg(relayId);
            }
          }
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
            const relayId = nextRelayId++;
            const origId = msg.id;
            const waitingExts = new Set(list.map((c) => c.id));
            const timer = setTimeout(() => flushAgg(relayId), 2500);
            getTargetsAgg.set(relayId, { client: ws, origId, waitingExts, targets: [], timer });
            const outText = JSON.stringify({ ...msg, id: relayId });
            for (const c of list) c.ws.send(outText);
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
            const relayId = nextRelayId++;
            pendingCalls.set(relayId, { extId: dest.id, client: ws, origId: msg.id });
            dest.ws.send(JSON.stringify({ ...msg, id: relayId }));
            return;
          }
          dest.ws.send(text);
        });
        ws.on('close', () => {
          cdpClients.delete(ws);
          for (const [relayId, pending] of pendingCalls) {
            if (pending.client === ws) pendingCalls.delete(relayId);
          }
          for (const [relayId, agg] of Array.from(getTargetsAgg.entries())) {
            if (agg.client === ws) {
              clearTimeout(agg.timer);
              getTargetsAgg.delete(relayId);
            }
          }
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

  // Periodically evict stale extension sockets (> 60s silent)
  const staleTimer = setInterval(() => {
    const now = Date.now();
    for (const conn of extConns.values()) {
      if (now - conn.lastSeenAt > 65000) {
        options.logger?.warn('Evicting stale extension socket', { connId: conn.id, brand: conn.browserBrand });
        try {
          conn.ws.terminate();
        } catch {
          // ignore
        }
      }
    }
  }, 20000);
  staleTimer.unref?.();

  return {
    port: actualPort,
    bridgeWsUrl: `ws://${host}:${actualPort}/bridge`,
    cdpWsUrl: `ws://${host}:${actualPort}/cdp`,
    httpBaseUrl: `http://${host}:${actualPort}`,
    isExtensionConnected: () => openExtConns().length > 0,
    close: async () => {
      clearInterval(staleTimer);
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

export interface EnsureBridgeResult {
  reused: boolean;
  httpBaseUrl: string;
  bridgeWsUrl: string;
  cdpWsUrl: string;
  close(): Promise<void>;
}

async function probeBridgeHealth(httpBaseUrl: string, timeoutMs = 350): Promise<boolean> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(`${httpBaseUrl}/health`, { signal: ctrl.signal });
    if (!res.ok) return false;
    const json = (await res.json()) as { ok?: boolean; extensionConnected?: boolean };
    return json.ok === true && typeof json.extensionConnected === 'boolean';
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Ensures a local FLASH MCP Extension Bridge is reachable on host:port.
 * Reuses an already-running bridge silently and handles concurrent startup races (EADDRINUSE).
 */
export async function ensureExtensionBridgeRunning(options: {
  host?: string;
  port?: number;
  token?: string;
  logger?: Logger;
} = {}): Promise<EnsureBridgeResult> {
  const host = options.host ?? '127.0.0.1';
  const port = options.port ?? 3849;
  const httpBaseUrl = `http://${host}:${port}`;
  const bridgeWsUrl = `ws://${host}:${port}/bridge`;
  const cdpWsUrl = `ws://${host}:${port}/cdp`;

  if (await probeBridgeHealth(httpBaseUrl)) {
    return { reused: true, httpBaseUrl, bridgeWsUrl, cdpWsUrl, close: async () => {} };
  }

  try {
    const started = await startExtensionBridge({ host, port, token: options.token, logger: options.logger });
    options.logger?.info('Auto-started in-process FLASH MCP Extension Bridge', { url: started.httpBaseUrl });
    return {
      reused: false,
      httpBaseUrl: started.httpBaseUrl,
      bridgeWsUrl: started.bridgeWsUrl,
      cdpWsUrl: started.cdpWsUrl,
      close: () => started.close(),
    };
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'EADDRINUSE' && (await probeBridgeHealth(httpBaseUrl, 800))) {
      return { reused: true, httpBaseUrl, bridgeWsUrl, cdpWsUrl, close: async () => {} };
    }
    throw err;
  }
}
