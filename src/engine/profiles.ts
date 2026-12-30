import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { FlashError } from '../utils/errors.js';

export type BrowserBrand = 'Chrome' | 'Brave' | 'Edge';

export interface BrowserProfileInfo {
  browser: BrowserBrand;
  profileDir: string;
  displayName: string;
  gaiaName?: string;
  email?: string;
  userDataDir: string;
  executablePath: string;
  executableExists: boolean;
}

interface BrowserLocation {
  browser: BrowserBrand;
  userDataDir: string;
  executableCandidates: string[];
}

function getBrowserLocations(): BrowserLocation[] {
  const home = os.homedir();
  if (process.platform === 'win32') {
    const local = process.env.LOCALAPPDATA ?? path.join(home, 'AppData', 'Local');
    const pf = process.env.PROGRAMFILES ?? 'C:\\Program Files';
    const pf86 = process.env['PROGRAMFILES(X86)'] ?? 'C:\\Program Files (x86)';
    return [
      {
        browser: 'Chrome',
        userDataDir: path.join(local, 'Google', 'Chrome', 'User Data'),
        executableCandidates: [
          path.join(pf, 'Google', 'Chrome', 'Application', 'chrome.exe'),
          path.join(pf86, 'Google', 'Chrome', 'Application', 'chrome.exe'),
          path.join(local, 'Google', 'Chrome', 'Application', 'chrome.exe'),
        ],
      },
      {
        browser: 'Brave',
        userDataDir: path.join(local, 'BraveSoftware', 'Brave-Browser', 'User Data'),
        executableCandidates: [
          path.join(pf, 'BraveSoftware', 'Brave-Browser', 'Application', 'brave.exe'),
          path.join(pf86, 'BraveSoftware', 'Brave-Browser', 'Application', 'brave.exe'),
          path.join(local, 'BraveSoftware', 'Brave-Browser', 'Application', 'brave.exe'),
        ],
      },
      {
        browser: 'Edge',
        userDataDir: path.join(local, 'Microsoft', 'Edge', 'User Data'),
        executableCandidates: [
          path.join(pf86, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
          path.join(pf, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
        ],
      },
    ];
  }
  if (process.platform === 'darwin') {
    const appSup = path.join(home, 'Library', 'Application Support');
    return [
      {
        browser: 'Chrome',
        userDataDir: path.join(appSup, 'Google', 'Chrome'),
        executableCandidates: ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'],
      },
      {
        browser: 'Brave',
        userDataDir: path.join(appSup, 'BraveSoftware', 'Brave-Browser'),
        executableCandidates: ['/Applications/Brave Browser.app/Contents/MacOS/Brave Browser'],
      },
      {
        browser: 'Edge',
        userDataDir: path.join(appSup, 'Microsoft Edge'),
        executableCandidates: ['/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge'],
      },
    ];
  }
  const cfg = path.join(home, '.config');
  return [
    {
      browser: 'Chrome',
      userDataDir: path.join(cfg, 'google-chrome'),
      executableCandidates: ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser'],
    },
    {
      browser: 'Brave',
      userDataDir: path.join(cfg, 'BraveSoftware', 'Brave-Browser'),
      executableCandidates: ['/usr/bin/brave-browser', '/usr/bin/brave'],
    },
    {
      browser: 'Edge',
      userDataDir: path.join(cfg, 'microsoft-edge'),
      executableCandidates: ['/usr/bin/microsoft-edge'],
    },
  ];
}

export function parseLocalStateProfiles(
  localStateJson: string,
  meta: { browser: BrowserBrand; userDataDir: string; executablePath: string; executableExists?: boolean },
): BrowserProfileInfo[] {
  let parsed: { profile?: { info_cache?: Record<string, { name?: string; gaia_name?: string; user_name?: string }> } };
  try {
    parsed = JSON.parse(localStateJson) as typeof parsed;
  } catch {
    return [];
  }
  const cache = parsed?.profile?.info_cache;
  if (!cache || typeof cache !== 'object') return [];
  const out: BrowserProfileInfo[] = [];
  for (const [profileDir, entry] of Object.entries(cache)) {
    if (!entry || typeof entry !== 'object') continue;
    out.push({
      browser: meta.browser,
      profileDir,
      displayName: String(entry.name || entry.gaia_name || profileDir),
      gaiaName: entry.gaia_name ? String(entry.gaia_name) : undefined,
      email: entry.user_name ? String(entry.user_name) : undefined,
      userDataDir: meta.userDataDir,
      executablePath: meta.executablePath,
      executableExists: meta.executableExists ?? fs.existsSync(meta.executablePath),
    });
  }
  return out;
}

export function discoverBrowserProfiles(options: { browser?: BrowserBrand } = {}): BrowserProfileInfo[] {
  const results: BrowserProfileInfo[] = [];
  for (const loc of getBrowserLocations()) {
    if (options.browser && loc.browser !== options.browser) continue;
    const localStatePath = path.join(loc.userDataDir, 'Local State');
    if (!fs.existsSync(localStatePath)) continue;
    const exe = loc.executableCandidates.find((p) => fs.existsSync(p)) ?? loc.executableCandidates[0];
    const exeExists = Boolean(exe && fs.existsSync(exe));
    try {
      const raw = fs.readFileSync(localStatePath, 'utf8');
      results.push(
        ...parseLocalStateProfiles(raw, {
          browser: loc.browser,
          userDataDir: loc.userDataDir,
          executablePath: exe,
          executableExists: exeExists,
        }),
      );
    } catch {
      // Locked or unreadable Local State — skip cleanly
    }
  }
  return results;
}

export function matchBrowserProfile(
  profiles: BrowserProfileInfo[],
  query?: string,
  browser?: BrowserBrand,
): BrowserProfileInfo | null {
  const pool = browser ? profiles.filter((p) => p.browser === browser) : profiles;
  if (pool.length === 0) return null;
  const q = (query ?? '').trim().toLowerCase();
  if (!q) {
    return pool.find((p) => p.profileDir === 'Default') ?? pool[0];
  }

  let best: { p: BrowserProfileInfo; score: number } | null = null;
  for (const p of pool) {
    const email = (p.email ?? '').toLowerCase();
    const disp = p.displayName.toLowerCase();
    const gaia = (p.gaiaName ?? '').toLowerCase();
    const dir = p.profileDir.toLowerCase();
    let score = 0;
    if (email && email === q) score = 100;
    else if (disp === q || gaia === q) score = 95;
    else if (dir === q) score = 90;
    else if (email && email.includes(q)) score = 75;
    else if (disp.includes(q) || gaia.includes(q)) score = 70;
    else if (dir.includes(q)) score = 60;
    else if (`${p.browser} ${disp} ${gaia} ${email} ${dir}`.toLowerCase().includes(q)) score = 40;
    if (score > 0 && (!best || score > best.score)) {
      best = { p, score };
    }
  }
  return best?.p ?? null;
}

function isPortFree(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const srv = net.createServer();
    srv.once('error', () => resolve(false));
    srv.once('listening', () => srv.close(() => resolve(true)));
    srv.listen(port, '127.0.0.1');
  });
}

export async function findFreeDebugPort(start = 9222, end = 9260): Promise<number> {
  for (let p = start; p <= end; p++) {
    if (await isPortFree(p)) return p;
  }
  throw new FlashError('BROWSER_LAUNCH_FAILED', `No free debugging port found in ${start}-${end}`);
}

async function probeCdpVersion(port: number, timeoutMs = 600): Promise<string | null> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(`http://127.0.0.1:${port}/json/version`, { signal: ctrl.signal });
    if (!res.ok) return null;
    const json = (await res.json()) as { webSocketDebuggerUrl?: string };
    return json.webSocketDebuggerUrl ?? null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export interface LaunchProfileResult {
  profile: BrowserProfileInfo;
  port: number;
  wsEndpoint: string;
  reused: boolean;
}

export async function launchBrowserProfile(options: {
  browser?: BrowserBrand;
  profileQuery?: string;
  url?: string;
  port?: number;
  timeoutMs?: number;
}): Promise<LaunchProfileResult> {
  const all = discoverBrowserProfiles({ browser: options.browser });
  const profile = matchBrowserProfile(all, options.profileQuery, options.browser);
  if (!profile) {
    throw new FlashError(
      'BROWSER_NOT_FOUND',
      `No matching browser profile found for browser="${options.browser ?? 'any'}" query="${options.profileQuery ?? ''}"`,
      { details: { available: all.map((p) => `${p.browser}: ${p.displayName} (${p.profileDir})`) } },
    );
  }
  if (!profile.executableExists) {
    throw new FlashError('BROWSER_NOT_FOUND', `${profile.browser} executable not found at ${profile.executablePath}`);
  }

  const targetPort = options.port ?? (await findFreeDebugPort(9222, 9260));
  if (options.port) {
    const existingWs = await probeCdpVersion(options.port);
    if (existingWs) {
      return { profile, port: options.port, wsEndpoint: existingWs, reused: true };
    }
  }

  const args = [
    `--remote-debugging-port=${targetPort}`,
    '--remote-allow-origins=*',
    `--profile-directory=${profile.profileDir}`,
    '--start-maximized',
    options.url ?? 'about:blank',
  ];

  if (process.platform === 'win32') {
    const escaped = [profile.executablePath, ...args]
      .map((a) => (a.includes(' ') ? `"${a.replace(/"/g, '\\"')}"` : a))
      .join(' ');
    const b64Cmd = Buffer.from(escaped, 'utf8').toString('base64');
    execFileSync(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        `$c = [System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String('${b64Cmd}')); Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{ CommandLine = $c } | Out-Null`,
      ],
      { windowsHide: true },
    );
  } else {
    const child = spawn(profile.executablePath, args, { detached: true, stdio: 'ignore' });
    child.unref();
  }

  const deadline = Date.now() + (options.timeoutMs ?? 12000);
  while (Date.now() < deadline) {
    const ws = await probeCdpVersion(targetPort, 500);
    if (ws) return { profile, port: targetPort, wsEndpoint: ws, reused: false };
    await new Promise((r) => setTimeout(r, 250));
  }

  throw new FlashError(
    'BROWSER_LAUNCH_FAILED',
    `${profile.browser} (${profile.displayName}) did not expose CDP on port ${targetPort}. Modern Chromium may block --remote-debugging-port on the default profile directory.`,
    { hint: 'Use the FLASH MCP Bridge extension in that profile (ws://127.0.0.1:3849/cdp) or pass a dedicated userDataDir.' },
  );
}
