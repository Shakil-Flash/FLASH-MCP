import type { FlashTab, NetworkEntry, SseEventEntry, WebSocketFrameEntry } from '../engine/tab.js';
import { FlashError } from '../utils/errors.js';
import { matchesUrlPattern } from '../utils/glob.js';

export function queryWsFrames(
  tab: FlashTab,
  filter: { urlPattern?: string; direction?: WebSocketFrameEntry['direction']; limit?: number } = {},
): WebSocketFrameEntry[] {
  let list = tab.wsFrames;
  if (filter.urlPattern) {
    list = list.filter((e) => e.url.includes(filter.urlPattern!) || matchesUrlPattern(e.url, filter.urlPattern!));
  }
  if (filter.direction) {
    list = list.filter((e) => e.direction === filter.direction);
  }
  return list.slice(-(filter.limit ?? 50));
}

export function querySseEvents(
  tab: FlashTab,
  filter: { urlPattern?: string; eventName?: string; limit?: number } = {},
): SseEventEntry[] {
  let list = tab.sseEvents;
  if (filter.urlPattern) {
    list = list.filter((e) => e.url.includes(filter.urlPattern!) || matchesUrlPattern(e.url, filter.urlPattern!));
  }
  if (filter.eventName) {
    list = list.filter((e) => e.eventName === filter.eventName);
  }
  return list.slice(-(filter.limit ?? 50));
}

export function networkEntryToCurl(entry: NetworkEntry): string {
  const parts: string[] = ['curl', '-X', shellQuote(entry.method), shellQuote(entry.url)];
  for (const [k, v] of Object.entries(entry.requestHeaders ?? {})) {
    if (k.startsWith(':')) continue;
    parts.push('-H', shellQuote(`${k}: ${v}`));
  }
  if (entry.postData) {
    parts.push('--data-raw', shellQuote(entry.postData));
  }
  return parts.join(' ');
}

function shellQuote(s: string): string {
  return `'${s.replace(/'/g, `'\\''`)}'`;
}

export interface NetworkFilter {
  urlPattern?: string;
  method?: string;
  status?: number;
  failedOnly?: boolean;
  resourceType?: string;
  limit?: number;
}

export function queryNetwork(tab: FlashTab, filter: NetworkFilter = {}): NetworkEntry[] {
  let list = tab.networkEntries;
  if (filter.urlPattern) {
    list = list.filter((e) => e.url.includes(filter.urlPattern!) || matchesUrlPattern(e.url, filter.urlPattern!));
  }
  if (filter.method) {
    const m = filter.method.toUpperCase();
    list = list.filter((e) => e.method.toUpperCase() === m);
  }
  if (filter.status !== undefined) {
    list = list.filter((e) => e.status === filter.status);
  }
  if (filter.failedOnly) {
    list = list.filter((e) => e.failed || e.blocked || (e.status !== undefined && e.status >= 400));
  }
  if (filter.resourceType) {
    const rt = filter.resourceType.toLowerCase();
    list = list.filter((e) => (e.resourceType ?? '').toLowerCase() === rt);
  }
  const limit = filter.limit ?? 50;
  return list.slice(-limit);
}

export async function getNetworkBody(
  tab: FlashTab,
  requestId: string,
  maxBytes = 262_144,
): Promise<{ requestId: string; url: string; mimeType?: string; body: string; base64Encoded: boolean }> {
  const entry = tab.networkEntries.find((e) => e.requestId === requestId);
  if (!entry) {
    throw new FlashError('NETWORK_ERROR', `Network request "${requestId}" not found in buffer`);
  }
  if (entry.responseBody !== undefined) {
    return {
      requestId,
      url: entry.url,
      mimeType: entry.mimeType,
      body: entry.responseBody.slice(0, maxBytes),
      base64Encoded: Boolean(entry.responseBodyBase64),
    };
  }
  const res = await tab.session.send<{ body: string; base64Encoded?: boolean }>('Network.getResponseBody', {
    requestId,
  });
  return {
    requestId,
    url: entry.url,
    mimeType: entry.mimeType,
    body: (res.body ?? '').slice(0, maxBytes),
    base64Encoded: Boolean(res.base64Encoded),
  };
}

/**
 * Exports the tab's captured network entries as standard HAR 1.2 JSON.
 */
export function exportHar(tab: FlashTab): Record<string, unknown> {
  return {
    log: {
      version: '1.2',
      creator: { name: 'FLASH MCP', version: '1.0.0' },
      pages: [
        {
          startedDateTime: new Date(tab.createdAt).toISOString(),
          id: tab.id,
          title: tab.title || tab.url,
          pageTimings: { onContentLoad: -1, onLoad: -1 },
        },
      ],
      entries: tab.networkEntries.map((e) => ({
        pageref: tab.id,
        startedDateTime: new Date(e.startTime).toISOString(),
        time: e.durationMs ?? 0,
        request: {
          method: e.method,
          url: e.url,
          httpVersion: 'HTTP/1.1',
          cookies: [],
          headers: Object.entries(e.requestHeaders ?? {}).map(([name, value]) => ({ name, value })),
          queryString: [],
          headersSize: -1,
          bodySize: e.postData ? e.postData.length : 0,
          ...(e.postData ? { postData: { mimeType: 'text/plain', text: e.postData } } : {}),
        },
        response: {
          status: e.status ?? 0,
          statusText: e.statusText ?? (e.failed ? e.errorText ?? 'Failed' : ''),
          httpVersion: 'HTTP/1.1',
          cookies: [],
          headers: Object.entries(e.responseHeaders ?? {}).map(([name, value]) => ({ name, value })),
          content: {
            size: e.encodedBytes ?? 0,
            mimeType: e.mimeType ?? 'application/octet-stream',
            ...(e.responseBody !== undefined ? { text: e.responseBody } : {}),
          },
          redirectURL: '',
          headersSize: -1,
          bodySize: e.encodedBytes ?? -1,
        },
        cache: {},
        timings: { send: 0, wait: e.durationMs ?? 0, receive: 0 },
      })),
    },
  };
}
