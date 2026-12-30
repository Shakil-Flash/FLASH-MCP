const dot = document.getElementById('dot');
const statusText = document.getElementById('statusText');
const bridgeUrlEl = document.getElementById('bridgeUrl');
const profileLabelEl = document.getElementById('profileLabel');
const bridgeTokenEl = document.getElementById('bridgeToken');
const tabCount = document.getElementById('tabCount');
const recordBtn = document.getElementById('recordBtn');
const recordCount = document.getElementById('recordCount');
const tabList = document.getElementById('tabList');
let isRecording = false;
const errorBox = document.getElementById('errorBox');

function showError(msg) {
  if (!msg) {
    errorBox.classList.add('hidden');
    errorBox.textContent = '';
  } else {
    errorBox.classList.remove('hidden');
    errorBox.textContent = msg;
  }
}

function render(state) {
  if (!state) return;
  dot.classList.toggle('live', state.connected);
  statusText.textContent = state.connected ? 'Connected' : 'Offline';
  if (!bridgeUrlEl.value) bridgeUrlEl.value = state.bridgeUrl || 'ws://127.0.0.1:3849/bridge';
  if (profileLabelEl && !profileLabelEl.value && state.profileLabel) profileLabelEl.value = state.profileLabel;
  tabCount.textContent = String((state.attachedTabs || []).length);
  isRecording = Boolean(state.recording);
  if (recordBtn) recordBtn.textContent = isRecording ? '■ Stop' : '● Record';
  if (recordCount) recordCount.textContent = `${state.recordedCount || 0} steps`;
  showError(state.lastError || '');

  tabList.innerHTML = '';
  for (const t of state.attachedTabs || []) {
    const row = document.createElement('div');
    row.className = 'tab-item';

    const meta = document.createElement('div');
    meta.className = 'tab-meta';
    const title = document.createElement('div');
    title.className = 'tab-title';
    title.textContent = t.title || '(untitled)';
    const url = document.createElement('div');
    url.className = 'tab-url';
    url.textContent = t.url || '';
    meta.appendChild(title);
    meta.appendChild(url);

    const btn = document.createElement('button');
    btn.className = 'detach';
    btn.textContent = 'Detach';
    btn.addEventListener('click', () => {
      chrome.runtime.sendMessage({ type: 'detach-tab', tabId: t.tabId }, (res) => {
        if (res?.state) render(res.state);
      });
    });

    row.appendChild(meta);
    row.appendChild(btn);
    tabList.appendChild(row);
  }
}

chrome.runtime.sendMessage({ type: 'get-state' }, (res) => {
  if (res?.state) render(res.state);
});

chrome.runtime.onMessage.addListener((msg) => {
  if (msg.type === 'state-update' && msg.state) render(msg.state);
});

document.getElementById('connectBtn').addEventListener('click', () => {
  chrome.runtime.sendMessage(
    {
      type: 'save-and-connect',
      bridgeUrl: bridgeUrlEl.value,
      profileLabel: profileLabelEl ? profileLabelEl.value : '',
      bridgeToken: bridgeTokenEl.value,
    },
    (res) => {
      if (res?.state) render(res.state);
      if (res?.error) showError(res.error);
    },
  );
});

document.getElementById('disconnectBtn').addEventListener('click', () => {
  chrome.runtime.sendMessage({ type: 'disconnect' }, (res) => {
    if (res?.state) render(res.state);
  });
});

document.getElementById('attachBtn').addEventListener('click', () => {
  chrome.runtime.sendMessage({ type: 'attach-active' }, (res) => {
    if (res?.state) render(res.state);
    if (!res?.ok && res?.error) showError(res.error);
  });
});

if (recordBtn) {
  recordBtn.addEventListener('click', () => {
    chrome.runtime.sendMessage({ type: isRecording ? 'stop-recording' : 'start-recording' }, (res) => {
      if (res?.state) render(res.state);
      if (!res?.ok && res?.error) showError(res.error);
    });
  });
}
