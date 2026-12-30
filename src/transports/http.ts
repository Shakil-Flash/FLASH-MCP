import http from 'node:http';
import { randomUUID } from 'node:crypto';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { handleDashboardRequest } from '../dashboard/server.js';
import type { FlashRuntime } from '../mcp/runtime.js';
import { createFlashMcpServer } from '../mcp/server.js';
import { matchesUrlPattern } from '../utils/glob.js';
import { FLASH_MCP_DISPLAY_NAME, FLASH_MCP_VERSION } from '../version.js';

export interface HttpServerHandle {
  url: string;
  port: number;
  close(): Promise<void>;
}

export async function startHttpServer(runtime: FlashRuntime): Promise<HttpServerHandle> {
  await runtime.initialize();
  const tCfg = runtime.config.transport;
  const authToken = tCfg.httpAuthToken;

  const sessions = new Map<string, StreamableHTTPServerTransport>();

  const httpServer = http.createServer(async (req, res) => {
    const reqUrl = new URL(req.url ?? '/', `http://${req.headers.host ?? `${tCfg.httpHost}:${tCfg.httpPort}`}`);

    // CORS headers
    const origin = req.headers.origin;
    if (origin && tCfg.corsOrigins.some((pat) => matchesUrlPattern(origin, pat))) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, mcp-session-id');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
      res.setHeader('Access-Control-Expose-Headers', 'mcp-session-id');
    }
    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }

    // Public health check
    if (reqUrl.pathname === '/health') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({
          ok: true,
          name: FLASH_MCP_DISPLAY_NAME,
          version: FLASH_MCP_VERSION,
          connected: runtime.browser.isConnected,
          profile: runtime.config.performance.profile,
          preset: runtime.config.tools.preset,
          sessions: sessions.size,
        }),
      );
      return;
    }

    // Public live dashboard UI & SSE stream
    if (await handleDashboardRequest(req, res, reqUrl, runtime)) {
      return;
    }

    // Optional Bearer auth
    if (authToken) {
      const header = req.headers.authorization ?? '';
      if (header !== `Bearer ${authToken}`) {
        res.writeHead(401, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: 'Unauthorized' }));
        return;
      }
    }

    if (reqUrl.pathname !== '/mcp') {
      res.writeHead(404, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'Not found. Use POST /mcp or GET /health.' }));
      return;
    }

    try {
      const sessionId = req.headers['mcp-session-id'] as string | undefined;
      let transport = sessionId ? sessions.get(sessionId) : undefined;

      if (!transport) {
        if (sessionId) {
          res.writeHead(404, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ error: 'Session not found' }));
          return;
        }
        const { server } = createFlashMcpServer(runtime);
        transport = new StreamableHTTPServerTransport({
          sessionIdGenerator: () => randomUUID(),
          onsessioninitialized: (sid) => {
            sessions.set(sid, transport!);
          },
        });
        transport.onclose = () => {
          const sid = transport?.sessionId;
          if (sid) sessions.delete(sid);
        };
        await server.connect(transport);
      }

      let body: unknown;
      if (req.method === 'POST') {
        body = await readJsonBody(req);
      }
      await transport.handleRequest(req, res, body);
    } catch (err) {
      runtime.logger.error('HTTP MCP request failed', { error: (err as Error).message });
      if (!res.headersSent) {
        res.writeHead(500, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: (err as Error).message }));
      }
    }
  });

  await new Promise<void>((resolve, reject) => {
    httpServer.once('error', reject);
    httpServer.listen(tCfg.httpPort, tCfg.httpHost, () => resolve());
  });

  const addr = httpServer.address();
  const actualPort = typeof addr === 'object' && addr ? addr.port : tCfg.httpPort;
  const url = `http://${tCfg.httpHost}:${actualPort}/mcp`;
  runtime.logger.info(`FLASH MCP Streamable HTTP ready at ${url}`);

  return {
    url,
    port: actualPort,
    close: async () => {
      for (const t of sessions.values()) {
        await t.close().catch(() => undefined);
      }
      sessions.clear();
      await new Promise<void>((resolve) => httpServer.close(() => resolve()));
      await runtime.shutdown();
    },
  };
}

function readJsonBody(req: http.IncomingMessage): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      if (!raw) return resolve(undefined);
      try {
        resolve(JSON.parse(raw));
      } catch (err) {
        reject(err);
      }
    });
    req.on('error', reject);
  });
}
