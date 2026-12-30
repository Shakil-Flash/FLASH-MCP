import { TRACKER_URL_PATTERNS } from '../config/defaults.js';
import type { BlockCategory } from '../config/schema.js';
import type { FlashTab, NetworkRule } from '../engine/tab.js';
import { matchesUrlPattern } from '../utils/glob.js';

const CATEGORY_RESOURCE_TYPES: Record<BlockCategory, string[]> = {
  image: ['Image'],
  font: ['Font'],
  media: ['Media'],
  stylesheet: ['Stylesheet'],
  websocket: ['WebSocket'],
  tracker: [],
};

let nextRuleNum = 1;

export async function syncTabInterception(tab: FlashTab): Promise<void> {
  if (tab.isDisposed) return;

  const hasNonTrackerCategory = Array.from(tab.blockedCategories).some((c) => c !== 'tracker');
  const needsFetch =
    tab.networkRules.length > 0 ||
    hasNonTrackerCategory ||
    Object.keys(tab.originHeaders).length > 0;

  // Bind handler once
  tab.requestInterceptorHook = async (params) => {
    await handlePausedRequest(tab, params);
  };

  // Use native Chromium C++ Network.setBlockedURLs for pure URL/tracker blocking
  // to avoid pausing every request through Node.js on heavy sites like YouTube/GitHub.
  const nativeBlockedUrls = needsFetch
    ? []
    : [
        ...tab.blockedUrlPatterns,
        ...(tab.blockedCategories.has('tracker') ? TRACKER_URL_PATTERNS : []),
      ];
  await tab.session.send('Network.setBlockedURLs', { urls: nativeBlockedUrls }).catch(() => undefined);

  if (needsFetch && !tab.fetchEnabled) {
    await tab.session.send('Fetch.enable', {
      patterns: [{ urlPattern: '*', requestStage: 'Request' }],
    });
    tab.fetchEnabled = true;
  } else if (!needsFetch && tab.fetchEnabled) {
    await tab.session.send('Fetch.disable').catch(() => undefined);
    tab.fetchEnabled = false;
  }
}

export async function setBlockedCategories(tab: FlashTab, categories: BlockCategory[]): Promise<void> {
  tab.blockedCategories = new Set(categories);
  await syncTabInterception(tab);
}

export async function addNetworkRule(
  tab: FlashTab,
  rule: Omit<NetworkRule, 'id'>,
): Promise<NetworkRule> {
  const full: NetworkRule = { ...rule, id: `r${nextRuleNum++}` };
  tab.networkRules.push(full);
  await syncTabInterception(tab);
  return full;
}

export async function removeNetworkRule(tab: FlashTab, ruleId: string): Promise<boolean> {
  const idx = tab.networkRules.findIndex((r) => r.id === ruleId);
  if (idx === -1) return false;
  tab.networkRules.splice(idx, 1);
  await syncTabInterception(tab);
  return true;
}

export async function clearNetworkRules(tab: FlashTab): Promise<void> {
  tab.networkRules = [];
  tab.blockedCategories.clear();
  tab.blockedUrlPatterns = [];
  await syncTabInterception(tab);
}

async function handlePausedRequest(tab: FlashTab, params: Record<string, unknown>): Promise<void> {
  if (tab.isDisposed) return;
  const requestId = String(params.requestId ?? '');
  const req = (params.request ?? {}) as { url?: string; method?: string; headers?: Record<string, string> };
  const url = String(req.url ?? '');
  const method = String(req.method ?? 'GET');
  const resourceType = params.resourceType ? String(params.resourceType) : '';

  try {
    // 1. User-defined rules take highest priority (latest rule wins)
    for (let i = tab.networkRules.length - 1; i >= 0; i--) {
      const rule = tab.networkRules[i];
      if (!matchesUrlPattern(url, rule.urlPattern)) continue;
      if (rule.resourceTypes && rule.resourceTypes.length > 0) {
        if (!rule.resourceTypes.some((rt) => rt.toLowerCase() === resourceType.toLowerCase())) continue;
      }

      if (rule.kind === 'block') {
        tab.recordBlockedNetwork(url, method, resourceType, `rule:${rule.id}`);
        await tab.session.send('Fetch.failRequest', { requestId, errorReason: 'BlockedByClient' });
        return;
      }

      if (rule.kind === 'mock') {
        const status = rule.status ?? 200;
        const bodyStr = rule.body ?? '';
        const headers: Array<{ name: string; value: string }> = [];
        const hasCt = Object.keys(rule.headers ?? {}).some((k) => k.toLowerCase() === 'content-type');
        if (!hasCt) {
          headers.push({ name: 'content-type', value: rule.contentType ?? 'application/json; charset=utf-8' });
        }
        for (const [k, v] of Object.entries(rule.headers ?? {})) {
          headers.push({ name: k, value: v });
        }
        tab.recordMockedNetwork(url, method, status, resourceType);
        await tab.session.send('Fetch.fulfillRequest', {
          requestId,
          responseCode: status,
          responseHeaders: headers,
          body: Buffer.from(bodyStr, 'utf8').toString('base64'),
        });
        return;
      }

      if (rule.kind === 'headers' && rule.headers) {
        const merged = { ...(req.headers ?? {}), ...rule.headers };
        await tab.session.send('Fetch.continueRequest', {
          requestId,
          headers: Object.entries(merged).map(([name, value]) => ({ name, value: String(value) })),
        });
        return;
      }
    }

    // 2. Category blocking (turbo mode etc.)
    for (const cat of tab.blockedCategories) {
      if (cat === 'tracker') {
        if (TRACKER_URL_PATTERNS.some((p) => matchesUrlPattern(url, p))) {
          tab.recordBlockedNetwork(url, method, resourceType, 'category:tracker');
          await tab.session.send('Fetch.failRequest', { requestId, errorReason: 'BlockedByClient' });
          return;
        }
      } else if (CATEGORY_RESOURCE_TYPES[cat].includes(resourceType)) {
        tab.recordBlockedNetwork(url, method, resourceType, `category:${cat}`);
        await tab.session.send('Fetch.failRequest', { requestId, errorReason: 'BlockedByClient' });
        return;
      }
    }

    // 3. Extra URL patterns from config
    if (tab.blockedUrlPatterns.some((p) => matchesUrlPattern(url, p))) {
      tab.recordBlockedNetwork(url, method, resourceType, 'config:blockUrlPatterns');
      await tab.session.send('Fetch.failRequest', { requestId, errorReason: 'BlockedByClient' });
      return;
    }

    // 4. Per-origin custom headers
    if (Object.keys(tab.originHeaders).length > 0) {
      const merged = { ...(req.headers ?? {}), ...tab.originHeaders };
      await tab.session.send('Fetch.continueRequest', {
        requestId,
        headers: Object.entries(merged).map(([name, value]) => ({ name, value: String(value) })),
      });
      return;
    }

    await tab.session.send('Fetch.continueRequest', { requestId });
  } catch {
    // Request may have been cancelled by navigation
    await tab.session.send('Fetch.continueRequest', { requestId }).catch(() => undefined);
  }
}
