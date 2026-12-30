import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export interface DiscoveredBrowser {
  name: string;
  executablePath: string;
  source: 'configured' | 'system' | 'playwright-cache';
}

function addIfExists(list: DiscoveredBrowser[], name: string, filePath: string, source: DiscoveredBrowser['source']): void {
  if (!filePath) return;
  if (fs.existsSync(filePath)) {
    const abs = path.resolve(filePath);
    if (!list.some((b) => b.executablePath.toLowerCase() === abs.toLowerCase())) {
      list.push({ name, executablePath: abs, source });
    }
  }
}

function discoverPlaywrightCache(): DiscoveredBrowser[] {
  const results: DiscoveredBrowser[] = [];
  const roots: string[] = [];
  if (process.env.PLAYWRIGHT_BROWSERS_PATH && process.env.PLAYWRIGHT_BROWSERS_PATH !== '0') {
    roots.push(process.env.PLAYWRIGHT_BROWSERS_PATH);
  }
  if (process.platform === 'win32' && process.env.LOCALAPPDATA) {
    roots.push(path.join(process.env.LOCALAPPDATA, 'ms-playwright'));
  } else if (process.platform === 'darwin') {
    roots.push(path.join(os.homedir(), 'Library', 'Caches', 'ms-playwright'));
  } else {
    roots.push(path.join(os.homedir(), '.cache', 'ms-playwright'));
  }

  for (const root of roots) {
    if (!fs.existsSync(root)) continue;
    let entries: string[] = [];
    try {
      entries = fs.readdirSync(root).sort().reverse();
    } catch {
      continue;
    }

    for (const entry of entries) {
      if (!entry.startsWith('chromium')) continue;
      const dir = path.join(root, entry);
      if (process.platform === 'win32') {
        addIfExists(results, `Playwright ${entry}`, path.join(dir, 'chrome-win', 'chrome.exe'), 'playwright-cache');
        addIfExists(results, `Playwright ${entry}`, path.join(dir, 'chrome-win64', 'chrome.exe'), 'playwright-cache');
        addIfExists(
          results,
          `Playwright ${entry}`,
          path.join(dir, 'chrome-headless-shell-win64', 'chrome-headless-shell.exe'),
          'playwright-cache',
        );
      } else if (process.platform === 'darwin') {
        addIfExists(
          results,
          `Playwright ${entry}`,
          path.join(dir, 'chrome-mac', 'Chromium.app', 'Contents', 'MacOS', 'Chromium'),
          'playwright-cache',
        );
        addIfExists(
          results,
          `Playwright ${entry}`,
          path.join(dir, 'chrome-mac-arm64', 'Google Chrome for Testing.app', 'Contents', 'MacOS', 'Google Chrome for Testing'),
          'playwright-cache',
        );
      } else {
        addIfExists(results, `Playwright ${entry}`, path.join(dir, 'chrome-linux', 'chrome'), 'playwright-cache');
        addIfExists(
          results,
          `Playwright ${entry}`,
          path.join(dir, 'chrome-headless-shell-linux64', 'chrome-headless-shell'),
          'playwright-cache',
        );
      }
    }
  }

  return results;
}

export function discoverBrowsers(configuredPath?: string): DiscoveredBrowser[] {
  const results: DiscoveredBrowser[] = [];
  if (configuredPath) {
    addIfExists(results, 'Configured Browser', configuredPath, 'configured');
  }

  if (process.platform === 'win32') {
    const pf = process.env['PROGRAMFILES'] ?? 'C:\\Program Files';
    const pf86 = process.env['PROGRAMFILES(X86)'] ?? 'C:\\Program Files (x86)';
    const local = process.env.LOCALAPPDATA ?? '';
    addIfExists(results, 'Google Chrome', path.join(pf, 'Google', 'Chrome', 'Application', 'chrome.exe'), 'system');
    addIfExists(results, 'Google Chrome', path.join(pf86, 'Google', 'Chrome', 'Application', 'chrome.exe'), 'system');
    if (local) {
      addIfExists(results, 'Google Chrome', path.join(local, 'Google', 'Chrome', 'Application', 'chrome.exe'), 'system');
      addIfExists(results, 'Chromium', path.join(local, 'Chromium', 'Application', 'chrome.exe'), 'system');
    }
    addIfExists(results, 'Microsoft Edge', path.join(pf, 'Microsoft', 'Edge', 'Application', 'msedge.exe'), 'system');
    addIfExists(results, 'Microsoft Edge', path.join(pf86, 'Microsoft', 'Edge', 'Application', 'msedge.exe'), 'system');
    addIfExists(results, 'Brave', path.join(pf, 'BraveSoftware', 'Brave-Browser', 'Application', 'brave.exe'), 'system');
  } else if (process.platform === 'darwin') {
    addIfExists(results, 'Google Chrome', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', 'system');
    addIfExists(results, 'Microsoft Edge', '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge', 'system');
    addIfExists(results, 'Chromium', '/Applications/Chromium.app/Contents/MacOS/Chromium', 'system');
    addIfExists(results, 'Brave', '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser', 'system');
  } else {
    const linuxBins: Array<[string, string]> = [
      ['Google Chrome', '/usr/bin/google-chrome'],
      ['Google Chrome', '/usr/bin/google-chrome-stable'],
      ['Chromium', '/usr/bin/chromium'],
      ['Chromium', '/usr/bin/chromium-browser'],
      ['Microsoft Edge', '/usr/bin/microsoft-edge'],
      ['Brave', '/usr/bin/brave-browser'],
    ];
    for (const [name, p] of linuxBins) {
      addIfExists(results, name, p, 'system');
    }
  }

  for (const pw of discoverPlaywrightCache()) {
    addIfExists(results, pw.name, pw.executablePath, pw.source);
  }

  return results;
}

export function pickBestBrowser(configuredPath?: string, headless = true): DiscoveredBrowser | undefined {
  const found = discoverBrowsers(configuredPath);
  if (found.length === 0) return undefined;
  if (configuredPath) {
    const exact = found.find((b) => b.source === 'configured');
    if (exact) return exact;
  }
  // Prefer full Chromium/Chrome (never headless-shell for headed mode; for headless prefer Chrome/Chromium full too for full DevTools fidelity)
  const full = found.filter((b) => !b.executablePath.toLowerCase().includes('headless-shell'));
  if (full.length > 0) return full[0];
  return headless ? found[0] : undefined;
}
