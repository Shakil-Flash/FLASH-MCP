const DEFAULT_BRIDGE_URL = 'ws://127.0.0.1:3849/bridge';
const DEBUGGER_VERSION = '1.3';

let ws = null;
let bridgeUrl = DEFAULT_BRIDGE_URL;
let bridgeToken = '';
let profileLabel = '';
let browserBrand = 'Chrome';
let autoConnect = true;
let connected = false;
let recording = false;
let recordedCount = 0;
let lastError = '';
let keepAliveTimer = null;
let reconnectTimer = null;

// tabId -> { targetId, sessionId, url, title }
const attachedTabs = new Map();

function tabSessionId(tabId) {
  return `ext-tab-${tabId}`;
}

function tabTargetId(tabId) {
  return `ext-target-${tabId}`;
}

function parseTabIdFromSession(sessionId) {
  if (!sessionId || !sessionId.startsWith('ext-tab-')) return null;
  const n = Number.parseInt(sessionId.slice(8), 10);
  return Number.isFinite(n) ? n : null;
}

function parseTabIdFromTarget(targetId) {
  if (!targetId || !targetId.startsWith('ext-target-')) return null;
  const n = Number.parseInt(targetId.slice(11), 10);
  return Number.isFinite(n) ? n : null;
}

async function detectBrowserBrand() {
  try {
    if (navigator.brave && typeof navigator.brave.isBrave === 'function' && (await navigator.brave.isBrave())) {
      return 'Brave';
    }
  } catch {
    // ignore
  }
  const ua = navigator.userAgent || '';
  if (/Edg\//.test(ua)) return 'Edge';
  if (/Brave/i.test(ua)) return 'Brave';
  return 'Chrome';
}

async function loadSettings() {
  browserBrand = await detectBrowserBrand();
  const data = await chrome.storage.local.get({
    bridgeUrl: DEFAULT_BRIDGE_URL,
    bridgeToken: '',
    profileLabel: '',
    autoConnect: true,
  });
  bridgeUrl = data.bridgeUrl || DEFAULT_BRIDGE_URL;
  bridgeToken = data.bridgeToken || '';
  profileLabel = data.profileLabel || '';
  autoConnect = data.autoConnect !== false;
}

function updateBadge() {
  if (!connected) {
    chrome.action.setBadgeText({ text: '' });
    return;
  }
  const count = attachedTabs.size;
  chrome.action.setBadgeText({ text: count > 0 ? String(count) : 'ON' });
  chrome.action.setBadgeBackgroundColor({ color: count > 0 ? '#10b981' : '#38bdf8' });
}

function sendWs(payload) {
  if (ws && ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(payload));
  }
}

function sendBridgeState() {
  sendWs({
    type: 'bridge-state',
    protocolVersion: 2,
    browserBrand,
    profileLabel,
    tabs: getStateSnapshot().attachedTabs,
  });
}

function broadcastState() {
  chrome.runtime.sendMessage({ type: 'state-update', state: getStateSnapshot() }).catch(() => {});
  sendBridgeState();
}

function getStateSnapshot() {
  return {
    connected,
    bridgeUrl,
    profileLabel,
    browserBrand,
    autoConnect,
    hasToken: Boolean(bridgeToken),
    recording,
    recordedCount,
    lastError,
    attachedTabs: Array.from(attachedTabs.entries()).map(([tabId, info]) => ({
      tabId,
      targetId: info.targetId,
      sessionId: info.sessionId,
      url: info.url,
      title: info.title,
    })),
  };
}

function connect() {
  if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) {
    return;
  }
  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }

  let url = bridgeUrl.trim();
  if (bridgeToken) {
    const sep = url.includes('?') ? '&' : '?';
    url = `${url}${sep}token=${encodeURIComponent(bridgeToken)}`;
  }

  try {
    ws = new WebSocket(url);
  } catch (err) {
    lastError = String(err.message || err);
    connected = false;
    updateBadge();
    broadcastState();
    return;
  }

  ws.onopen = () => {
    connected = true;
    lastError = '';
    updateBadge();
    sendWs({
      type: 'bridge-hello',
      protocolVersion: 2,
      version: '2.0.0',
      browserBrand,
      profileLabel,
      capabilities: ['cdp-1.3', 'tab-owner', 'recorder-v1'],
      tabs: getStateSnapshot().attachedTabs,
    });
    if (keepAliveTimer) clearInterval(keepAliveTimer);
    keepAliveTimer = setInterval(() => {
      sendWs({ type: 'ping', ts: Date.now() });
    }, 20000);
    broadcastState();
  };

  ws.onmessage = async (ev) => {
    let msg;
    try {
      msg = JSON.parse(ev.data);
    } catch {
      return;
    }
    if (msg.type === 'pong') return;
    if (typeof msg.id === 'number' && msg.method) {
      await handleCdpCommand(msg);
    }
  };

  ws.onclose = () => {
    connected = false;
    ws = null;
    if (keepAliveTimer) {
      clearInterval(keepAliveTimer);
      keepAliveTimer = null;
    }
    updateBadge();
    broadcastState();
    if (autoConnect) {
      reconnectTimer = setTimeout(connect, 3000);
    }
  };

  ws.onerror = () => {
    lastError = 'Bridge server not reachable. Run: node dist/cli.js bridge';
    broadcastState();
  };
}

function disconnect() {
  autoConnect = false;
  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
  if (ws) {
    try {
      ws.close();
    } catch {
      // ignore
    }
    ws = null;
  }
  connected = false;
  updateBadge();
  broadcastState();
}

async function attachTab(tabId) {
  if (attachedTabs.has(tabId)) {
    return attachedTabs.get(tabId);
  }
  const tab = await chrome.tabs.get(tabId);
  const url = tab.url || tab.pendingUrl || '';
  if (url && /^(chrome|edge|devtools|chrome-extension):/i.test(url)) {
    throw new Error(`Cannot attach to internal browser page: ${url}`);
  }
  await chrome.debugger.attach({ tabId }, DEBUGGER_VERSION);
  const info = {
    targetId: tabTargetId(tabId),
    sessionId: tabSessionId(tabId),
    url: url || 'about:blank',
    title: tab.title || '',
  };
  attachedTabs.set(tabId, info);
  updateBadge();
  broadcastState();
  return info;
}

async function detachTab(tabId) {
  if (!attachedTabs.has(tabId)) return;
  attachedTabs.delete(tabId);
  try {
    await chrome.debugger.detach({ tabId });
  } catch {
    // may already be detached
  }
  updateBadge();
  broadcastState();
}

async function handleCdpCommand(msg) {
  const { id, method, params = {}, sessionId } = msg;
  const replyOk = (result) => sendWs({ id, result: result ?? {} });
  const replyErr = (message, code = -32000) => sendWs({ id, error: { code, message: String(message) } });

  try {
    // Browser-level & Target-level commands handled directly in extension
    if (method === 'Browser.getVersion') {
      replyOk({
        protocolVersion: DEBUGGER_VERSION,
        product: 'Chrome (FLASH MCP Extension Bridge)',
        userAgent: navigator.userAgent,
      });
      return;
    }

    if (method === 'Target.getTargets') {
      const targetInfos = Array.from(attachedTabs.entries()).map(([tabId, info]) => ({
        targetId: info.targetId,
        type: 'page',
        title: info.title,
        url: info.url,
        attached: true,
        browserContextId: 'default',
        tabId,
      }));
      // Also expose currently open normal http(s) tabs so FLASH MCP can discover them
      if (targetInfos.length === 0) {
        const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
        for (const t of tabs) {
          if (t.id && t.url && /^https?:/i.test(t.url)) {
            targetInfos.push({
              targetId: tabTargetId(t.id),
              type: 'page',
              title: t.title || '',
              url: t.url,
              attached: false,
              browserContextId: 'default',
              tabId: t.id,
            });
          }
        }
      }
      replyOk({ targetInfos });
      return;
    }

    if (method === 'Target.attachToTarget') {
      const tabId = parseTabIdFromTarget(params.targetId);
      if (!tabId) {
        replyErr(`Unknown targetId: ${params.targetId}`);
        return;
      }
      const info = await attachTab(tabId);
      replyOk({ sessionId: info.sessionId });
      return;
    }

    if (method === 'Target.detachFromTarget') {
      const tabId = parseTabIdFromSession(params.sessionId || sessionId);
      if (tabId) await detachTab(tabId);
      replyOk({});
      return;
    }

    if (method === 'Target.createTarget') {
      const requestedUrl = params.url || 'about:blank';
      const created = await chrome.tabs.create({ url: requestedUrl, active: true });
      if (!created.id) {
        replyErr('Failed to create Chrome tab');
        return;
      }
      const targetUrl = created.url || created.pendingUrl || requestedUrl;
      if (!/^(chrome|edge|devtools|chrome-extension):/i.test(targetUrl)) {
        await attachTab(created.id).catch(() => undefined);
      }
      replyOk({ targetId: tabTargetId(created.id) });
      return;
    }

    if (method === 'Target.closeTarget') {
      const tabId = parseTabIdFromTarget(params.targetId);
      if (tabId) {
        await detachTab(tabId);
        await chrome.tabs.remove(tabId).catch(() => {});
      }
      replyOk({ success: true });
      return;
    }

    if (method === 'Browser.close') {
      // Never close the user's real browser via extension bridge!
      replyOk({});
      return;
    }

    if (method === 'Target.setAutoAttach' || method === 'Target.createBrowserContext' || method === 'Target.disposeBrowserContext') {
      replyOk({});
      return;
    }

    // Never shrink a real user Chrome tab with the legacy 1280x800 startup override.
    if (
      method === 'Emulation.setDeviceMetricsOverride' &&
      params.width === 1280 &&
      params.height === 800 &&
      !params.mobile
    ) {
      replyOk({});
      return;
    }

    // Session-scoped CDP commands forwarded to chrome.debugger
    const tabId = parseTabIdFromSession(sessionId);
    if (!tabId) {
      replyErr(`No attached tab for sessionId: ${sessionId || '(none)'}. Click "Attach Active Tab" in the FLASH MCP Bridge popup.`);
      return;
    }
    if (!attachedTabs.has(tabId)) {
      await attachTab(tabId);
    }
    const result = await chrome.debugger.sendCommand({ tabId }, method, params);
    replyOk(result ?? {});
  } catch (err) {
    replyErr(err?.message || String(err));
  }
}

// Forward Chrome debugger CDP events to FLASH MCP
chrome.debugger.onEvent.addListener((source, method, params) => {
  if (!source.tabId || !attachedTabs.has(source.tabId)) return;
  if (method === 'Page.frameNavigated' && params?.frame && !params.frame.parentId && params.frame.url) {
    const info = attachedTabs.get(source.tabId);
    if (info) info.url = params.frame.url;
  }
  sendWs({
    method,
    params: params ?? {},
    sessionId: tabSessionId(source.tabId),
  });
});

chrome.debugger.onDetach.addListener((source) => {
  if (source.tabId && attachedTabs.has(source.tabId)) {
    attachedTabs.delete(source.tabId);
    updateBadge();
    broadcastState();
  }
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  const info = attachedTabs.get(tabId);
  if (info) {
    if (changeInfo.url) info.url = changeInfo.url;
    if (changeInfo.title) info.title = changeInfo.title;
    else if (tab.title) info.title = tab.title;
  }
  if (recording && changeInfo.status === 'complete' && tab.url && /^https?:/i.test(tab.url)) {
    chrome.scripting.executeScript({ target: { tabId }, files: ['recorder.js'] }).catch(() => {});
  }
});

chrome.tabs.onRemoved.addListener((tabId) => {
  if (attachedTabs.has(tabId)) {
    attachedTabs.delete(tabId);
    updateBadge();
    broadcastState();
  }
});

// Popup message RPC
chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  (async () => {
    try {
      if (msg.type === 'get-state') {
        sendResponse({ ok: true, state: getStateSnapshot() });
      } else if (msg.type === 'save-and-connect') {
        bridgeUrl = (msg.bridgeUrl || DEFAULT_BRIDGE_URL).trim();
        bridgeToken = (msg.bridgeToken || '').trim();
        profileLabel = (msg.profileLabel || '').trim();
        autoConnect = true;
        await chrome.storage.local.set({ bridgeUrl, bridgeToken, profileLabel, autoConnect });
        if (ws) ws.close();
        setTimeout(connect, 100);
        sendResponse({ ok: true, state: getStateSnapshot() });
      } else if (msg.type === 'disconnect') {
        await chrome.storage.local.set({ autoConnect: false });
        disconnect();
        sendResponse({ ok: true, state: getStateSnapshot() });
      } else if (msg.type === 'attach-active') {
        const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
        if (!tab?.id) throw new Error('No active tab found');
        await attachTab(tab.id);
        sendResponse({ ok: true, state: getStateSnapshot() });
      } else if (msg.type === 'detach-tab') {
        await detachTab(msg.tabId);
        sendResponse({ ok: true, state: getStateSnapshot() });
      } else if (msg.type === 'start-recording') {
        const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
        if (!tab?.id || !tab.url || !/^https?:/i.test(tab.url)) {
          throw new Error('Open an http(s) tab to record');
        }
        recording = true;
        recordedCount = 0;
        await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['recorder.js'] });
        sendWs({ type: 'record-step', step: { op: 'navigate', url: tab.url, ts: Date.now() } });
        recordedCount += 1;
        broadcastState();
        sendResponse({ ok: true, state: getStateSnapshot() });
      } else if (msg.type === 'stop-recording') {
        recording = false;
        const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
        if (tab?.id) {
          chrome.scripting
            .executeScript({ target: { tabId: tab.id }, func: () => window.__flashRecorderStop?.() })
            .catch(() => {});
        }
        broadcastState();
        sendResponse({ ok: true, state: getStateSnapshot() });
      } else if (msg.type === 'recorder-step' && recording) {
        recordedCount += 1;
        sendWs({ type: 'record-step', step: msg.step });
        broadcastState();
        sendResponse({ ok: true });
      } else {
        sendResponse({ ok: false, error: 'Unknown command' });
      }
    } catch (err) {
      lastError = err?.message || String(err);
      sendResponse({ ok: false, error: lastError, state: getStateSnapshot() });
    }
  })();
  return true;
});

chrome.alarms.create('flash-bridge-keepalive', { periodInMinutes: 0.5 });
chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === 'flash-bridge-keepalive' && autoConnect && !connected) {
    connect();
  }
});

chrome.runtime.onInstalled.addListener(async () => {
  await loadSettings();
  if (autoConnect) connect();
});

chrome.runtime.onStartup.addListener(async () => {
  await loadSettings();
  if (autoConnect) connect();
});

loadSettings().then(() => {
  if (autoConnect) connect();
});
