export const DASHBOARD_HTML = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>FLASH MCP</title>
<link rel="icon" type="image/svg+xml" href="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 64 64'%3E%3Crect width='64' height='64' rx='14' fill='%230b1120'/%3E%3Cpath d='M36 9L17 35h14l-4 20 20-27H33z' fill='%2338bdf8'/%3E%3C/svg%3E">
<style>
  :root {
    color-scheme: dark;
    --bg: #090c12;
    --card: #111622;
    --card-2: #161d2d;
    --border: #202a3f;
    --text: #edf2fc;
    --muted: #8494b2;
    --accent: #38bdf8;
    --ok: #34d399;
    --err: #f87171;
    --mono: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  }
  * { box-sizing: border-box; margin: 0; padding: 0; }
  body {
    background: var(--bg);
    color: var(--text);
    font: 14px/1.5 system-ui, -apple-system, sans-serif;
    min-height: 100vh;
  }
  .wrap { max-width: 1120px; margin: 0 auto; padding: 20px; }

  /* Minimal Header */
  header {
    display: flex; align-items: center; justify-content: space-between; gap: 12px;
    padding: 14px 20px; border-bottom: 1px solid var(--border); background: var(--card);
    position: sticky; top: 0; z-index: 20;
  }
  .brand { display: flex; align-items: center; gap: 10px; font-weight: 700; font-size: 15px; letter-spacing: .03em; }
  .dot { width: 9px; height: 9px; border-radius: 50%; background: var(--muted); }
  .dot.live { background: var(--ok); box-shadow: 0 0 10px var(--ok); }
  .nav { display: flex; gap: 6px; }
  button {
    background: var(--card-2); color: var(--text); border: 1px solid var(--border);
    border-radius: 8px; padding: 7px 14px; cursor: pointer; font: 600 13px system-ui, sans-serif;
    transition: .15s;
  }
  button:hover { border-color: var(--accent); color: #fff; }
  button.active { background: rgba(56,189,248,.16); border-color: var(--accent); color: var(--accent); }
  button.primary { background: var(--accent); border-color: var(--accent); color: #06101b; }
  button.primary:hover { filter: brightness(1.08); color: #06101b; }

  .view { display: none; }
  .view.active { display: block; }

  /* Clean KPI Strip */
  .stats { display: grid; grid-template-columns: repeat(3, 1fr); gap: 12px; margin-bottom: 16px; }
  @media (max-width: 700px) { .stats { grid-template-columns: 1fr; } }
  .stat {
    background: var(--card); border: 1px solid var(--border); border-radius: 12px;
    padding: 14px 18px; display: flex; flex-direction: column; gap: 4px;
  }
  .stat .label { color: var(--muted); font-size: 12px; }
  .stat .val { font-size: 20px; font-weight: 700; font-family: var(--mono); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }

  /* Main Live Grid */
  .live-grid { display: grid; grid-template-columns: 1.45fr 1fr; gap: 16px; }
  @media (max-width: 900px) { .live-grid { grid-template-columns: 1fr; } }
  .card { background: var(--card); border: 1px solid var(--border); border-radius: 12px; overflow: hidden; }
  .card-hd {
    padding: 12px 16px; border-bottom: 1px solid var(--border);
    display: flex; justify-content: space-between; align-items: center; gap: 8px;
    font-weight: 600; font-size: 13px; color: var(--muted);
  }
  .url { color: var(--accent); font-family: var(--mono); font-size: 12px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 65%; }
  .screen {
    background: #05070b; min-height: 360px; display: flex; align-items: center; justify-content: center;
  }
  .screen img { width: 100%; max-height: 480px; object-fit: contain; display: block; }
  .empty { color: var(--muted); font-size: 13px; padding: 24px; text-align: center; }

  .feed { max-height: 420px; overflow-y: auto; }
  .item {
    padding: 10px 16px; border-bottom: 1px solid rgba(32,42,63,.55);
    display: flex; align-items: center; gap: 10px; font-size: 13px;
  }
  .badge { padding: 2px 7px; border-radius: 999px; font-size: 11px; font-weight: 700; flex-shrink: 0; }
  .ok { background: rgba(52,211,153,.14); color: var(--ok); }
  .err { background: rgba(248,113,113,.14); color: var(--err); }
  .grow { flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-family: var(--mono); font-size: 12px; }
  .time { color: var(--muted); font-family: var(--mono); font-size: 11.5px; flex-shrink: 0; }

  /* Simple Settings */
  .settings-stack { display: flex; flex-direction: column; gap: 16px; max-width: 780px; margin: 0 auto; }
  .mode-row { display: grid; grid-template-columns: repeat(3, 1fr); gap: 12px; }
  @media (max-width: 640px) { .mode-row { grid-template-columns: 1fr; } }
  .mode-card {
    background: var(--card); border: 1.5px solid var(--border); border-radius: 12px;
    padding: 16px; text-align: left; cursor: pointer; transition: .15s;
  }
  .mode-card:hover { border-color: var(--accent); }
  .mode-card.active { border-color: var(--accent); background: rgba(56,189,248,.1); }
  .mode-card strong { display: block; font-size: 15px; margin-bottom: 4px; color: var(--text); }
  .mode-card span { color: var(--muted); font-size: 12.5px; font-weight: 400; line-height: 1.4; }

  .toggles { display: flex; flex-direction: column; }
  .toggle-row {
    display: flex; justify-content: space-between; align-items: center; gap: 16px;
    padding: 14px 18px; border-bottom: 1px solid rgba(32,42,63,.6);
  }
  .toggle-row:last-child { border-bottom: none; }
  .toggle-row strong { display: block; font-size: 14px; font-weight: 600; }
  .toggle-row small { color: var(--muted); font-size: 12px; }
  input[type=checkbox].switch {
    appearance: none; width: 42px; height: 24px; border-radius: 999px;
    background: #243049; border: 1px solid var(--border); position: relative;
    cursor: pointer; transition: .18s; flex-shrink: 0;
  }
  input[type=checkbox].switch::after {
    content: ''; position: absolute; top: 2px; left: 2px; width: 18px; height: 18px;
    border-radius: 50%; background: #e6ecf8; transition: .18s;
  }
  input[type=checkbox].switch:checked { background: var(--accent); border-color: var(--accent); }
  input[type=checkbox].switch:checked::after { transform: translateX(18px); background: #06101b; }

  .save-row { display: flex; justify-content: space-between; align-items: center; gap: 12px; flex-wrap: wrap; }
  details { background: var(--card); border: 1px solid var(--border); border-radius: 12px; overflow: hidden; }
  summary { padding: 12px 16px; cursor: pointer; font-weight: 600; color: var(--muted); font-size: 13px; list-style: none; }
  summary:hover { color: var(--text); }
  details[open] summary { border-bottom: 1px solid var(--border); }
  textarea {
    width: 100%; min-height: 260px; background: #070a10; color: #c7d6f0;
    border: none; padding: 14px; font: 12px/1.5 var(--mono); resize: vertical;
  }
  textarea:focus { outline: none; }
  .adv-actions { padding: 10px 14px; display: flex; gap: 8px; border-top: 1px solid var(--border); justify-content: flex-end; }
  .toast {
    position: fixed; bottom: 20px; right: 20px; background: var(--card-2); border: 1px solid var(--ok);
    color: var(--text); padding: 10px 16px; border-radius: 10px; font-size: 13px; font-weight: 600;
    box-shadow: 0 8px 24px rgba(0,0,0,.45); display: none; z-index: 40;
  }
  .toast.err { border-color: var(--err); color: #fca5a5; }
  .toast.show { display: block; }
  .packs { display: flex; gap: 8px; flex-wrap: wrap; padding: 14px 18px; }
</style>
</head>
<body>
<header>
  <div class="brand">
    <span id="connDot" class="dot"></span>
    <span>FLASH MCP</span>
    <span id="modeBadge" class="badge ok" style="font-size:10.5px">AUTO</span>
  </div>
  <nav class="nav">
    <button class="active" data-view="live">Live</button>
    <button data-view="macros">Macros</button>
    <button data-view="settings">Settings</button>
    <button id="btnStop" style="border-color:rgba(248,113,113,.5);color:#fca5a5" title="Emergency Stop & release stuck keys">STOP</button>
  </nav>
</header>

<div id="toast" class="toast"></div>

<main class="wrap">
  <!-- LIVE VIEW -->
  <section id="view-live" class="view active">
    <div class="stats">
      <div class="stat">
        <span class="label">Status</span>
        <span class="val" id="kStatus">Ready</span>
      </div>
      <div class="stat">
        <span class="label">Average Speed</span>
        <span class="val" id="kSpeed">0 ms</span>
      </div>
      <div class="stat">
        <span class="label">Active Page</span>
        <span class="val" id="kTab" style="font-size:15px">about:blank</span>
      </div>
    </div>

    <div class="live-grid">
      <div class="card">
        <div class="card-hd">
          <span>Live Browser</span>
          <span class="url" id="activeUrl">about:blank</span>
        </div>
        <div class="screen">
          <img id="screenImg" alt="Live browser view" style="display:none">
          <div id="screenEmpty" class="empty">Waiting for browser frame…</div>
        </div>
      </div>

      <div class="card">
        <div class="card-hd">
          <span>Recent Actions</span>
          <span id="actionCount" style="font-family:var(--mono);font-size:12px">0</span>
        </div>
        <div class="feed" id="feed">
          <div class="empty">No actions yet</div>
        </div>
      </div>
      <div class="card">
        <div class="card-hd">
          <span>Connected Profiles</span>
          <button id="btnRefreshBridge" style="padding:4px 10px;font-size:12px">Refresh</button>
        </div>
        <div class="packs" id="extProfiles"><span class="muted">Checking bridge…</span></div>
      </div>
    </div>
  </section>

  <!-- MACROS & RECORDINGS STUDIO -->
  <section id="view-macros" class="view">
    <div class="settings-stack" style="max-width:920px">
      <div class="card">
        <div class="card-hd">
          <span>Extension Recordings</span>
          <div style="display:flex;gap:8px">
            <button id="btnLoadRec" style="padding:4px 10px;font-size:12px">Refresh</button>
            <button id="btnClearRec" style="padding:4px 10px;font-size:12px">Clear</button>
          </div>
        </div>
        <div class="feed" id="recList" style="max-height:260px"><div class="empty">Click "● Record" in the Chrome/Brave extension popup to record steps</div></div>
        <div class="adv-actions" style="justify-content:space-between;align-items:center">
          <input id="macroName" placeholder="macro-name" style="background:#070a10;border:1px solid var(--border);color:var(--text);padding:7px 10px;border-radius:8px;font:13px var(--mono)">
          <button id="btnSaveRec" class="primary">Save as Macro</button>
        </div>
      </div>
      <div class="card">
        <div class="card-hd"><span>Saved Macros</span></div>
        <div class="feed" id="macroList" style="max-height:260px"><div class="empty">No saved macros yet</div></div>
      </div>
      <details>
        <summary>Playwright Export Preview ▾</summary>
        <textarea id="pwCode" readonly></textarea>
      </details>
    </div>
  </section>

  <!-- CLEAN SETTINGS VIEW -->
  <section id="view-settings" class="view">
    <div class="settings-stack">
      <div>
        <h2 style="font-size:16px;margin-bottom:10px">Mode</h2>
        <div class="mode-row">
          <button class="mode-card" data-preset="balanced">
            <strong>Auto</strong>
            <span>Fast, full-page viewing, plays songs &amp; downloads cleanly.</span>
          </button>
          <button class="mode-card" data-preset="turbo">
            <strong>Turbo</strong>
            <span>Blocks heavy ads &amp; images for maximum speed.</span>
          </button>
          <button class="mode-card" data-preset="faithful">
            <strong>Human</strong>
            <span>Natural mouse motion &amp; full page loading.</span>
          </button>
        </div>
      </div>

      <div class="card">
        <div class="card-hd"><span>Quick Controls</span></div>
        <div class="toggles">
          <div class="toggle-row">
            <div>
              <strong>Animated mouse cursor</strong>
              <small>Show a glowing moving pointer &amp; click ripple inside web pages</small>
            </div>
            <input type="checkbox" class="switch" id="opt_cursor">
          </div>
          <div class="toggle-row">
            <div>
              <strong>Auto mode (clicks, songs &amp; downloads)</strong>
              <small>Allow MCP to click, play media, fill forms, and download files automatically</small>
            </div>
            <input type="checkbox" class="switch" id="opt_auto">
          </div>
          <div class="toggle-row">
            <div>
              <strong>Real Windows mouse &amp; keyboard control</strong>
              <small>Allow <code>flash_mouse</code> &amp; <code>flash_keyboard</code> to move, click, and type anywhere</small>
            </div>
            <input type="checkbox" class="switch" id="opt_osMouse">
          </div>
          <div class="toggle-row">
            <div>
              <strong>Block trackers &amp; ads</strong>
              <small>Speed up pages by blocking common analytics and ad scripts</small>
            </div>
            <input type="checkbox" class="switch" id="opt_trackers">
          </div>
          <div class="toggle-row">
            <div>
              <strong>Cursor speed mode</strong>
              <small>Instant (hidden), Fast (non-blocking glow), or Demo (slow visible glides)</small>
            </div>
            <div style="display:flex;gap:6px">
              <button type="button" data-cursor="instant">Instant</button>
              <button type="button" data-cursor="fast">Fast</button>
              <button type="button" data-cursor="demo">Demo</button>
            </div>
          </div>
          <div class="toggle-row">
            <div>
              <strong>Auto-dismiss cookie popups</strong>
              <small>Safely close benign consent banners (never touches auth or payment modals)</small>
            </div>
            <input type="checkbox" class="switch" id="opt_popups">
          </div>
          <div class="toggle-row">
            <div>
              <strong>Prompt-injection protection</strong>
              <small>Hide suspicious hidden text before returning snapshots to AI</small>
            </div>
            <input type="checkbox" class="switch" id="opt_sanitize">
          </div>
        </div>
      </div>

      <div class="card">
        <div class="card-hd"><span>Saved Profiles</span></div>
        <div class="packs" id="profilePacks"></div>
      </div>

      <div class="save-row">
        <div style="display:flex;gap:8px;flex-wrap:wrap">
          <button id="btnReset">Reset Defaults</button>
          <button id="btnCopyExt" title="Copy unpacked extension folder path">Copy extension/ Path</button>
        </div>
        <button id="btnSave" class="primary">Save Settings</button>
      </div>

      <details>
        <summary>Advanced JSON Configuration ▾</summary>
        <textarea id="rawJson" spellcheck="false"></textarea>
        <div class="adv-actions">
          <button id="btnReloadPlugins">Reload Plugins</button>
          <button id="btnApplyRaw" class="active">Apply JSON</button>
        </div>
      </details>
    </div>
  </section>
</main>

<script>
const $ = (id) => document.getElementById(id);
let cfg = null;
let extPath = '';

function toast(msg, isErr = false) {
  const el = $('toast');
  el.textContent = msg;
  el.className = 'toast show' + (isErr ? ' err' : '');
  clearTimeout(window.__t);
  window.__t = setTimeout(() => { el.className = 'toast'; }, 2400);
}

function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// View tabs
document.querySelectorAll('[data-view]').forEach((btn) => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('[data-view]').forEach((b) => b.classList.remove('active'));
    btn.classList.add('active');
    document.querySelectorAll('.view').forEach((v) => v.classList.remove('active'));
    $('view-' + btn.dataset.view).classList.add('active');
    if (btn.dataset.view === 'settings') loadSettings();
    if (btn.dataset.view === 'macros') loadMacros();
  });
});

let lastRecSteps = [];
async function loadBridgeProfiles() {
  try {
    const r = await (await fetch('/dashboard/api/bridge')).json();
    const exts = r.bridge?.extensions || [];
    $('extProfiles').innerHTML = exts.length
      ? exts.map((e) => '<span class="badge ok">' + esc(e.browserBrand) + ': ' + esc(e.profileLabel) + ' (' + e.tabCount + ')</span>').join(' ')
      : '<span class="empty" style="padding:4px">No extension connected</span>';
  } catch {}
}

async function loadMacros() {
  try {
    const rec = await (await fetch('/dashboard/api/recordings')).json();
    lastRecSteps = rec.steps || [];
    $('recList').innerHTML = lastRecSteps.length
      ? lastRecSteps.map((s, i) => '<div class="item"><span class="badge ok">' + (i + 1) + '</span><span class="grow">' + esc(s.op) + ' ' + esc(s.target || s.url || '') + ' ' + esc(s.value || '') + '</span></div>').join('')
      : '<div class="empty">No recorded steps yet</div>';
  } catch {}
  try {
    const st = await (await fetch('/dashboard/api/state')).json();
    const ms = st.macros || [];
    $('macroList').innerHTML = ms.length
      ? ms.map((m) => '<div class="item"><span class="grow">' + esc(m.name) + ' (' + (m.steps?.length || 0) + ' steps)</span><button onclick="exportPw(\\'' + esc(m.name) + '\\')" style="padding:4px 10px;font-size:12px">Playwright</button></div>').join('')
      : '<div class="empty">No saved macros yet</div>';
  } catch {}
}

window.exportPw = async (name) => {
  const res = await (await fetch('/dashboard/api/playwright?name=' + encodeURIComponent(name))).json();
  $('pwCode').value = res.code || '';
  document.querySelector('#view-macros details').open = true;
  toast('Exported ' + name + ' to Playwright');
};

$('btnRefreshBridge').addEventListener('click', loadBridgeProfiles);
$('btnLoadRec').addEventListener('click', loadMacros);
$('btnClearRec').addEventListener('click', async () => {
  await fetch('/dashboard/api/recordings?clear=1', { method: 'DELETE' });
  loadMacros();
  toast('Cleared recordings');
});
$('btnSaveRec').addEventListener('click', async () => {
  const name = ($('macroName').value || '').trim() || ('macro-' + Date.now());
  const res = await (await fetch('/dashboard/api/recordings/save', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name, steps: lastRecSteps }),
  })).json();
  if (!res.ok) { toast(res.error || 'Save failed', true); return; }
  toast('Saved macro: ' + name);
  loadMacros();
});

let isStopped = false;
$('btnStop').addEventListener('click', async () => {
  const url = isStopped ? '/dashboard/api/resume' : '/dashboard/api/stop';
  const res = await (await fetch(url, { method: 'POST' })).json();
  isStopped = Boolean(res.emergencyStop);
  $('btnStop').textContent = isStopped ? 'RESUME' : 'STOP';
  $('btnStop').style.background = isStopped ? 'rgba(248,113,113,.25)' : '';
  toast(isStopped ? 'Emergency STOP active (keys released)' : 'Resumed FLASH MCP', isStopped);
});
loadBridgeProfiles();

// Mode cards
document.querySelectorAll('[data-preset]').forEach((btn) => {
  btn.addEventListener('click', async () => {
    const preset = btn.dataset.preset;
    const res = await fetch('/dashboard/api/preset', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ preset }),
    });
    const data = await res.json();
    if (data.config) { cfg = data.config; syncSettings(cfg); }
    toast('Switched to ' + btn.querySelector('strong').textContent + ' mode');
  });
});

function syncSettings(c) {
  if (!c) return;
  document.querySelectorAll('[data-preset]').forEach((b) => {
    b.classList.toggle('active', b.dataset.preset === c.performance.profile);
  });
  $('modeBadge').textContent = c.performance.profile === 'balanced' ? 'AUTO' : c.performance.profile.toUpperCase();
  $('opt_cursor').checked = c.performance.visualCursor !== false;
  $('opt_auto').checked = !c.security.readOnly && c.security.allowDownloads !== false;
  $('opt_osMouse').checked = Boolean(c.security.allowDesktopControl);
  $('opt_trackers').checked = (c.performance.blockCategories || []).includes('tracker');
  $('opt_sanitize').checked = c.snapshot.sanitizePromptInjection !== false;
  $('opt_popups').checked = Boolean(c.performance.autoDismissPopups);
  const cm = c.performance.cursorMode || (c.performance.visualCursor === false ? 'instant' : 'fast');
  document.querySelectorAll('[data-cursor]').forEach((b) => b.classList.toggle('active', b.dataset.cursor === cm));
  $('rawJson').value = JSON.stringify(c, null, 2);
}

async function loadSettings() {
  const res = await fetch('/dashboard/api/config');
  const data = await res.json();
  cfg = data.config;
  extPath = data.extensionPath || '';
  syncSettings(cfg);

  try {
    const pr = await (await fetch('/dashboard/api/profiles')).json();
    $('profilePacks').innerHTML = (pr.profiles || []).map((p) =>
      '<button onclick="loadPack(\\'' + esc(p.name) + '\\')" title="' + esc(p.summary) + '">' + esc(p.name) + '</button>'
    ).join('');
  } catch {}
}

window.loadPack = async (name) => {
  const res = await fetch('/dashboard/api/profiles/load', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name, save: true }),
  });
  const data = await res.json();
  if (!data.ok) { toast(data.error || 'Failed', true); return; }
  cfg = data.config;
  syncSettings(cfg);
  toast('Applied & saved profile: ' + name);
};

$('btnSave').addEventListener('click', async () => {
  const cats = new Set((cfg?.performance?.blockCategories) || []);
  if ($('opt_trackers').checked) cats.add('tracker');
  else cats.delete('tracker');

  const activeCursor = document.querySelector('[data-cursor].active')?.dataset?.cursor || 'fast';
  const autoOn = $('opt_auto').checked;
  const patch = {
    performance: {
      visualCursor: $('opt_cursor').checked && activeCursor !== 'instant',
      cursorMode: activeCursor,
      autoDismissPopups: $('opt_popups').checked,
      blockCategories: Array.from(cats),
    },
    security: {
      readOnly: !autoOn,
      allowDownloads: autoOn,
      allowDesktopControl: $('opt_osMouse').checked,
    },
    snapshot: {
      sanitizePromptInjection: $('opt_sanitize').checked,
    },
  };
  const res = await fetch('/dashboard/api/config/save', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ patch }),
  });
  const data = await res.json();
  if (!data.ok) { toast(data.error || 'Save failed', true); return; }
  cfg = data.config;
  syncSettings(cfg);
  toast('Settings saved & applied live');
});

$('btnReset').addEventListener('click', async () => {
  const res = await fetch('/dashboard/api/config/reset', { method: 'POST' });
  const data = await res.json();
  if (data.ok) { cfg = data.config; syncSettings(cfg); toast('Reset to defaults'); }
});

$('btnCopyExt').addEventListener('click', async () => {
  const text = extPath || 'extension';
  try {
    await navigator.clipboard.writeText(text);
    toast('Copied: ' + text);
  } catch {
    toast(text);
  }
});

document.querySelectorAll('[data-cursor]').forEach((btn) => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('[data-cursor]').forEach((b) => b.classList.remove('active'));
    btn.classList.add('active');
    $('opt_cursor').checked = btn.dataset.cursor !== 'instant';
  });
});

$('btnReloadPlugins').addEventListener('click', async () => {
  const res = await fetch('/dashboard/api/plugins/reload', { method: 'POST' });
  const data = await res.json();
  toast(data.ok ? 'Reloaded ' + data.count + ' plugin(s)' : (data.error || 'Failed'), !data.ok);
});

$('btnApplyRaw').addEventListener('click', async () => {
  try {
    const patch = JSON.parse($('rawJson').value);
    const res = await fetch('/dashboard/api/config/save', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ patch }),
    });
    const data = await res.json();
    if (!data.ok) { toast(data.error || 'Invalid config', true); return; }
    cfg = data.config;
    syncSettings(cfg);
    toast('Advanced JSON saved & applied');
  } catch (err) { toast('Invalid JSON: ' + err.message, true); }
});

function applyState(s) {
  $('connDot').classList.toggle('live', s.connected);
  $('kStatus').textContent = s.emergencyStop ? 'PAUSED' : (s.connected ? 'Connected' : 'Standby');
  if (typeof s.emergencyStop === 'boolean') {
    isStopped = s.emergencyStop;
    $('btnStop').textContent = isStopped ? 'RESUME' : 'STOP';
    $('btnStop').style.background = isStopped ? 'rgba(248,113,113,.25)' : '';
  }
  $('kSpeed').textContent = (s.telemetry.avgLatencyMs || 0) + ' ms';
  $('modeBadge').textContent = s.profile === 'balanced' ? 'AUTO' : String(s.profile || 'AUTO').toUpperCase();
  const title = s.tabs?.[0]?.title || s.activeUrl || 'about:blank';
  $('kTab').textContent = title;
  $('activeUrl').textContent = s.activeUrl || 'about:blank';

  const recent = (s.telemetry.recent || []).slice().reverse();
  $('actionCount').textContent = recent.length;
  $('feed').innerHTML = recent.length
    ? recent.map((t) =>
        '<div class="item">' +
          '<span class="badge ' + (t.ok ? 'ok' : 'err') + '">' + (t.ok ? 'OK' : 'ERR') + '</span>' +
          '<span class="grow">' + esc(t.tool) + '</span>' +
          '<span class="time">' + t.durationMs + 'ms</span>' +
        '</div>'
      ).join('')
    : '<div class="empty">No actions yet</div>';
}

const es = new EventSource('/dashboard/stream');
es.addEventListener('state', (ev) => { try { applyState(JSON.parse(ev.data)); } catch {} });
es.addEventListener('frame', (ev) => {
  try {
    const data = JSON.parse(ev.data);
    $('screenImg').src = 'data:image/jpeg;base64,' + data.data;
    $('screenImg').style.display = 'block';
    $('screenEmpty').style.display = 'none';
  } catch {}
});

fetch('/dashboard/api/state').then((r) => r.json()).then(applyState).catch(() => {});
</script>
</body>
</html>`;
