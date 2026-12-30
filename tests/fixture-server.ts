import http from 'node:http';

export interface FixtureServer {
  baseUrl: string;
  port: number;
  close(): Promise<void>;
}

export async function startFixtureServer(): Promise<FixtureServer> {
  const server = http.createServer((req, res) => {
    const u = new URL(req.url ?? '/', 'http://127.0.0.1');
    const p = u.pathname;

    if (p === '/api/data') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ source: 'real-server', ok: true, items: ['alpha', 'beta'] }));
      return;
    }

    if (p === '/api/headers') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ headers: req.headers }));
      return;
    }

    if (p === '/api/fail') {
      res.writeHead(500, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'boom' }));
      return;
    }

    if (p === '/asset.png') {
      res.writeHead(200, { 'content-type': 'image/png' });
      res.end(
        Buffer.from(
          'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
          'base64',
        ),
      );
      return;
    }

    if (p === '/frame') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(`<!doctype html><html><body><p>Inside Iframe</p><button id="frame-btn">Frame Action</button></body></html>`);
      return;
    }

    if (p === '/page2') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(`<!doctype html><html><head><title>Page Two</title></head><body><main><h1>Welcome to Page Two</h1><p>Secondary route content.</p><a href="/">Back Home</a></main></body></html>`);
      return;
    }

    if (p === '/heal') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(`<!doctype html><html><head><title>Heal Test</title></head><body>
        <div id="mount"><button id="target-btn" data-testid="magic-btn" onclick="document.getElementById('out').textContent='HEALED_CLICK'">Magic Button</button></div>
        <div id="out">WAIT</div>
        <script>
          window.replaceButton = () => {
            const mount = document.getElementById('mount');
            mount.innerHTML = '<button id="target-btn" data-testid="magic-btn" onclick="document.getElementById(\\'out\\').textContent=\\'HEALED_CLICK\\'">Magic Button</button>';
          };
        </script>
      </body></html>`);
      return;
    }

    // Default main fixture page
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(`<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <title>FLASH Fixture Home</title>
  <meta name="description" content="Comprehensive test page for FLASH MCP">
  <meta property="og:title" content="FLASH OG Title">
  <meta name="twitter:card" content="summary">
  <link rel="canonical" href="http://127.0.0.1/canonical">
  <script type="application/ld+json">{"@type":"SoftwareApplication","name":"FLASH MCP"}</script>
  <style>
    body { font-family: sans-serif; margin: 20px; }
    .hidden-el { display: none; }
    #theme-box { padding: 12px; border: 1px solid #333; }
    @media (prefers-color-scheme: dark) { #theme-box { background: #111; color: #fff; } }
    #drag-src, #drag-dst { display: inline-block; width: 80px; height: 40px; border: 1px solid #888; margin: 8px; text-align: center; line-height: 40px; }
  </style>
</head>
<body>
  <header>
    <h1>FLASH MCP Test App</h1>
    <nav>
      <a href="/page2">Go to Page 2</a>
      <a href="https://example.org/ext">External Link</a>
    </nav>
  </header>
  <main>
    <article>
      <h2>Overview</h2>
      <p>Hello <strong>FLASH</strong> world with <code>CDP</code> power.</p>
    </article>

    <form id="profile-form" action="/submit" method="post">
      <label for="username">Username</label>
      <input id="username" name="username" type="text" placeholder="Enter username" required>

      <label for="email">Email</label>
      <input id="email" name="email" type="email" placeholder="you@flash.dev">

      <label for="role">Role</label>
      <select id="role" name="role">
        <option value="dev">Developer</option>
        <option value="arch">Architect</option>
        <option value="ops">Operations</option>
      </select>

      <label><input id="agree" type="checkbox"> Agree to terms</label>
      <button id="save-btn" type="button">Save Profile</button>
    </form>

    <div id="result">IDLE</div>
    <div class="hidden-el" id="secret-hidden">Should stay hidden</div>
    <div id="theme-box">Theme Detector</div>

    <input id="file-input" type="file">
    <div id="file-status">NO_FILE</div>

    <button id="alert-btn" type="button">Open Prompt</button>
    <div id="dialog-result">NO_DIALOG</div>

    <button id="err-btn" type="button">Throw Error</button>
    <button id="fetch-btn" type="button">Fetch API</button>
    <div id="api-out"></div>

    <button id="dbl-btn" type="button">Double Click Me</button>
    <div id="dbl-out"></div>

    <table id="stats">
      <caption>Metrics</caption>
      <thead><tr><th>Name</th><th>Score</th></tr></thead>
      <tbody>
        <tr><td>Speed</td><td>99</td></tr>
        <tr><td>Tokens</td><td>95</td></tr>
      </tbody>
    </table>

    <section class="products">
      <div class="card"><span class="title">Alpha</span><span class="price">$10</span><a href="/item/1">View</a></div>
      <div class="card"><span class="title">Beta</span><span class="price">$20</span><a href="/item/2">View</a></div>
      <div class="card"><span class="title">Gamma</span><span class="price">$30</span><a href="/item/3">View</a></div>
    </section>

    <div id="shadow-host"></div>
    <iframe src="/frame" width="300" height="80" title="Test Frame"></iframe>
    <img id="test-img" src="/asset.png" alt="tiny pixel" width="16" height="16">
  </main>

  <script>
    console.log('fixture-loaded');
    document.getElementById('save-btn').addEventListener('click', () => {
      const u = document.getElementById('username').value;
      const r = document.getElementById('role').value;
      const a = document.getElementById('agree').checked;
      document.getElementById('result').textContent = 'SAVED:' + u + ':' + r + ':' + a;
      const badge = document.createElement('span');
      badge.id = 'saved-badge';
      badge.textContent = 'Profile Updated';
      document.getElementById('result').appendChild(badge);
    });
    document.getElementById('dbl-btn').addEventListener('dblclick', () => {
      document.getElementById('dbl-out').textContent = 'DOUBLE_CLICKED';
    });
    document.getElementById('file-input').addEventListener('change', (e) => {
      const f = e.target.files[0];
      document.getElementById('file-status').textContent = f ? 'FILE:' + f.name : 'NO_FILE';
    });
    document.getElementById('alert-btn').addEventListener('click', () => {
      const ans = prompt('Your name?', 'guest');
      document.getElementById('dialog-result').textContent = 'PROMPT:' + ans;
    });
    document.getElementById('err-btn').addEventListener('click', () => {
      console.error('intentional-console-error');
      setTimeout(() => { throw new Error('intentional-uncaught-error'); }, 0);
    });
    document.getElementById('fetch-btn').addEventListener('click', async () => {
      const r = await fetch('/api/data');
      document.getElementById('api-out').textContent = await r.text();
    });
    // Attach open shadow root
    const host = document.getElementById('shadow-host');
    const sr = host.attachShadow({ mode: 'open' });
    sr.innerHTML = '<button id="shadow-btn">Shadow Button</button>';
  </script>
</body>
</html>`);
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    port,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}
