import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { findOcrMatches } from '../../src/actions/os-ocr.js';
import { TOOL_PRESET_MEMBERS } from '../../src/config/defaults.js';
import { generateAuditHtmlReport } from '../../src/diagnostics/html-report.js';
import { WatchManager } from '../../src/mcp/watcher.js';
import { deleteMockProfile, listMockProfiles, loadMockProfile, saveMockProfile } from '../../src/network/mock-store.js';
import { appendAuditLog, checkDesktopAppPolicy, readRecentAuditEntries } from '../../src/security/audit-log.js';

describe('FLASH MCP v2.1.0 — OCR, Safety, Mocks, Reports & Watchers', () => {
  it('finds clickable OCR bounding box centers', () => {
    const matches = findOcrMatches(
      [
        {
          text: 'Select Folder',
          rect: { x: 100, y: 200, w: 120, h: 30 },
          words: [
            { text: 'Select', rect: { x: 100, y: 200, w: 50, h: 30 } },
            { text: 'Folder', rect: { x: 160, y: 200, w: 60, h: 30 } },
          ],
        },
      ],
      'folder',
    );
    expect(matches[0]).toEqual({ text: 'Folder', rect: { x: 160, y: 200, w: 60, h: 30 }, cx: 190, cy: 215 });
  });

  it('enforces desktop app allow/deny lists and writes redacted JSONL audit log', () => {
    expect(() =>
      checkDesktopAppPolicy('Bitwarden - Vault', { allowDesktopApps: [], denyDesktopApps: ['bitwarden'] }),
    ).toThrow(/denyDesktopApps/i);
    expect(() =>
      checkDesktopAppPolicy('Calc', { allowDesktopApps: ['notepad', 'brave'], denyDesktopApps: [] }),
    ).toThrow(/allowDesktopApps/i);
    expect(() =>
      checkDesktopAppPolicy('Notepad', { allowDesktopApps: ['notepad'], denyDesktopApps: [] }),
    ).not.toThrow();

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'flash-audit-'));
    try {
      const logPath = path.join(tmp, 'audit.jsonl');
      appendAuditLog({ ts: new Date().toISOString(), tool: 'flash_keyboard', ok: true, durationMs: 12, target: 'Bearer eyJhbGci.abc.def' }, logPath);
      const entries = readRecentAuditEntries(10, logPath);
      expect(entries).toHaveLength(1);
      expect(entries[0].target).not.toContain('eyJhbGci.abc.def');
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('saves, lists, loads, and deletes persistent API mock suites', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'flash-mocks-'));
    try {
      saveMockProfile('demo-api', [{ kind: 'mock', urlPattern: '*/api/*', status: 200, body: '{"ok":true}' }], { dir });
      expect(listMockProfiles(dir)).toHaveLength(1);
      expect(loadMockProfile('demo-api', dir).rules[0].status).toBe(200);
      expect(deleteMockProfile('demo-api', dir)).toBe(true);
      expect(listMockProfiles(dir)).toHaveLength(0);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('generates standalone self-contained HTML site audit report', () => {
    const html = generateAuditHtmlReport({
      url: 'https://example.com',
      title: 'Example',
      audit: { url: 'https://example.com', score: 89, a11yScore: 82, seoScore: 96, issueCount: 1, issues: [{ severity: 'warning', category: 'a11y', code: 'dup-id', message: '1 dup id' }] },
      perf: { url: 'https://example.com', ttfbMs: 120, domContentLoadedMs: 300, loadMs: 800, fcpMs: 500, cls: 0, domNodes: 100, resourceCount: 5, totalTransferBytes: 50000, jsHeapUsedMb: 10, jsHeapTotalMb: 20, networkErrors: 0, consoleErrors: 0 },
      totalTransferKb: 48.8,
      imageTransferKb: 10,
      heavyAssets: [{ url: 'https://example.com/a.jpg', type: 'Image', kb: 10, ms: 50 }],
      placeholderLinks: [{ text: 'WA', href: 'https://wa.me/', reason: 'Empty phone' }],
      canvasCount: 0,
      desktopOverflowX: false,
      mobileOverflowX: false,
      mergedHeadings: [],
      consoleErrors: [],
      consoleWarnings: [],
      failedNetwork: [],
    });
    expect(html).toContain('FLASH MCP Site Audit');
    expect(html).toContain('https://wa.me/');
    expect(html).toContain('dup-id');
  });

  it('manages watchers cleanly and registers all v2.1 tools in full preset', () => {
    const wm = new WatchManager();
    const w = wm.create({ name: 'test', kind: 'http_status', target: 'https://example.com', expected: '200', intervalSec: 60, notify: false });
    expect(wm.list()).toHaveLength(1);
    expect(wm.remove(w.id)).toBe(true);
    wm.clearAll();

    for (const t of ['flash_ocr', 'flash_clipboard', 'flash_app', 'flash_notify', 'flash_watch']) {
      expect(TOOL_PRESET_MEMBERS.full).toContain(t);
    }
  });
});
