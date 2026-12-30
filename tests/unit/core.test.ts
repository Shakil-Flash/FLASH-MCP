import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { DEFAULT_CONFIG, resolveEnabledTools } from '../../src/config/defaults.js';
import { applyConfigPatch, applyPerformancePreset, loadConfig } from '../../src/config/loader.js';
import { interpolateTemplate } from '../../src/macro/runner.js';
import { SecurityGuard, isPrivateOrReservedHost } from '../../src/security/guard.js';
import { diffSnapshots } from '../../src/snapshot/diff.js';
import { RefStore } from '../../src/snapshot/ref-store.js';
import type { SnapshotResult } from '../../src/snapshot/types.js';
import { matchesDomain, matchesGlob, matchesUrlPattern } from '../../src/utils/glob.js';
import { redactHeaders, redactText, truncate } from '../../src/utils/redact.js';
import { estimateTokens, savingsPercent } from '../../src/utils/tokens.js';

describe('Config & Presets', () => {
  it('loads defaults and applies env + overrides', () => {
    const loaded = loadConfig({
      ignoreFiles: true,
      env: { FLASH_MCP_PERF_PROFILE: 'turbo', FLASH_MCP_READ_ONLY: 'true' },
      overrides: { tools: { preset: 'core' } },
    });
    expect(loaded.config.performance.profile).toBe('turbo');
    expect(loaded.config.performance.blockCategories).toContain('image');
    expect(loaded.config.security.readOnly).toBe(true);
    expect(loaded.config.tools.preset).toBe('core');
  });

  it('resolves enabled tools with preset + include + exclude + plugins', () => {
    const cfg = applyConfigPatch(DEFAULT_CONFIG, {
      tools: { preset: 'core', include: ['flash_eval'], exclude: ['flash_screenshot'] },
    });
    const enabled = resolveEnabledTools(cfg, ['flash_custom']);
    expect(enabled.has('flash_navigate')).toBe(true);
    expect(enabled.has('flash_eval')).toBe(true);
    expect(enabled.has('flash_custom')).toBe(true);
    expect(enabled.has('flash_screenshot')).toBe(false);
    expect(enabled.has('flash_network')).toBe(false);
  });

  it('switches performance presets cleanly', () => {
    const turbo = applyPerformancePreset(DEFAULT_CONFIG, 'turbo');
    expect(turbo.snapshot.defaultMode).toBe('interactive');
    expect(turbo.performance.disableAnimations).toBe(true);
    const faithful = applyPerformancePreset(turbo, 'faithful');
    expect(faithful.performance.interactionMode).toBe('human');
    expect(faithful.performance.blockCategories).toEqual([]);
  });
});

describe('Glob & Domain matching', () => {
  it('matches domains including wildcards and apex', () => {
    expect(matchesDomain('example.com', '*.example.com')).toBe(true);
    expect(matchesDomain('sub.example.com', '*.example.com')).toBe(true);
    expect(matchesDomain('otherexample.com', '*.example.com')).toBe(false);
    expect(matchesDomain('api.test.io', 'api.*.io')).toBe(true);
  });

  it('matches URL globs across slashes', () => {
    expect(matchesUrlPattern('https://cdn.example.com/a/b/c.png', 'https://cdn.example.com/*')).toBe(true);
    expect(matchesUrlPattern('https://www.google-analytics.com/collect', '*google-analytics.com*')).toBe(true);
    expect(matchesGlob('foo/bar', 'foo/*')).toBe(true);
  });
});

describe('SecurityGuard', () => {
  it('detects private/reserved hosts (IPv4 & IPv6)', () => {
    expect(isPrivateOrReservedHost('localhost')).toBe(true);
    expect(isPrivateOrReservedHost('127.0.0.1')).toBe(true);
    expect(isPrivateOrReservedHost('10.0.0.5')).toBe(true);
    expect(isPrivateOrReservedHost('169.254.169.254')).toBe(true);
    expect(isPrivateOrReservedHost('192.168.1.10')).toBe(true);
    expect(isPrivateOrReservedHost('172.20.0.1')).toBe(true);
    expect(isPrivateOrReservedHost('::1')).toBe(true);
    expect(isPrivateOrReservedHost('93.184.216.34')).toBe(false);
    expect(isPrivateOrReservedHost('example.com')).toBe(false);
  });

  it('blocks disallowed domains, private networks, javascript:, and file://', () => {
    const guard = new SecurityGuard(() => ({
      ...DEFAULT_CONFIG.security,
      allowPrivateNetworks: false,
      allowFileUrls: false,
      allowDomains: ['*.trusted.com'],
      denyDomains: ['evil.trusted.com'],
      readOnly: true,
      allowEval: false,
    }));

    expect(() => guard.checkNavigationUrl('http://127.0.0.1:8080')).toThrow();
    expect(() => guard.checkNavigationUrl('file:///etc/passwd')).toThrow();
    expect(() => guard.checkNavigationUrl('javascript:alert(1)')).toThrow();
    expect(() => guard.checkNavigationUrl('https://evil.trusted.com')).toThrow();
    expect(() => guard.checkNavigationUrl('https://untrusted.org')).toThrow();
    expect(guard.checkNavigationUrl('https://app.trusted.com/dash')).toBe('https://app.trusted.com/dash');
    expect(() => guard.checkAction('click')).toThrow();
    expect(() => guard.checkEval()).toThrow();
  });

  it('sandboxes upload roots against path traversal', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'flash-sec-'));
    const okFile = path.join(tmp, 'safe.txt');
    const outsideFile = path.join(os.tmpdir(), `outside-${Date.now()}.txt`);
    fs.writeFileSync(okFile, 'ok');
    fs.writeFileSync(outsideFile, 'no');
    try {
      const guard = new SecurityGuard(() => ({
        ...DEFAULT_CONFIG.security,
        uploadRoots: [tmp],
      }));
      expect(guard.validateUploadPaths([okFile])).toEqual([path.resolve(okFile)]);
      expect(() => guard.validateUploadPaths([outsideFile])).toThrow();
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
      fs.rmSync(outsideFile, { force: true });
    }
  });
});

describe('Redaction, Tokens, RefStore, Diff & Templates', () => {
  it('redacts sensitive headers and bearer tokens', () => {
    const h = redactHeaders({ Authorization: 'Bearer secret123', Accept: 'application/json', 'x-custom-secret': 'val' }, ['x-custom-secret']);
    expect(h.Authorization).toBe('[REDACTED]');
    expect(h['x-custom-secret']).toBe('[REDACTED]');
    expect(h.Accept).toBe('application/json');
    expect(redactText('header Bearer eyJhbGci.abc.def ok')).toContain('[REDACTED]');
    expect(truncate('abcdef', 3).truncated).toBe(true);
  });

  it('estimates tokens and savings accurately', () => {
    expect(estimateTokens('')).toBe(0);
    expect(estimateTokens('Hello world this is a test')).toBeGreaterThan(3);
    expect(savingsPercent(1000, 100)).toBe(90);
  });

  it('preserves stable refs via backend id and semantic fingerprint', () => {
    const store = new RefStore();
    const fp = { role: 'button', name: 'Save', tag: 'button', id: 'save-btn', nthOfRole: 0 };
    const r1 = store.assign({ backendDOMNodeId: 10, fingerprint: fp, interactive: true });
    const r2 = store.assign({ backendDOMNodeId: 10, fingerprint: fp, interactive: true });
    const r3 = store.assign({ backendDOMNodeId: 99, fingerprint: fp, interactive: true });
    expect(r1).toBe('e1');
    expect(r2).toBe('e1');
    expect(r3).toBe('e1');
    expect(store.get('@e1')?.backendDOMNodeId).toBe(99);
  });

  it('computes compact incremental snapshot diffs', () => {
    const mk = (nodes: SnapshotResult['nodes'], formatted: string): SnapshotResult => ({
      url: 'http://example.com',
      title: 'Test',
      mode: 'compact',
      timestamp: Date.now(),
      captureMs: 5,
      viewport: { width: 1280, height: 800, scrollX: 0, scrollY: 0, scrollHeight: 800, readyState: 'complete' },
      nodes,
      rawNodeCount: 50,
      truncated: false,
      frameCount: 1,
      formatted,
      approxTokens: 100,
    });
    const prev = mk(
      [
        { ref: 'e1', role: 'textbox', name: 'Name', value: '', depth: 0, interactive: true, states: [], inViewport: true, signature: 'textbox|Name||' },
        { ref: 'e2', role: 'button', name: 'Save', depth: 0, interactive: true, states: [], inViewport: true, signature: 'button|Save||' },
      ],
      'x'.repeat(2000),
    );
    const next = mk(
      [
        { ref: 'e1', role: 'textbox', name: 'Name', value: 'Alice', depth: 0, interactive: true, states: [], inViewport: true, signature: 'textbox|Name|Alice|' },
        { ref: 'e2', role: 'button', name: 'Save', depth: 0, interactive: true, states: [], inViewport: true, signature: 'button|Save||' },
        { role: 'status', name: 'Saved!', depth: 0, interactive: false, states: [], inViewport: true, signature: 'status|Saved!||' },
      ],
      'x'.repeat(2200),
    );
    const diff = diffSnapshots(prev, next);
    expect(diff.changed.length).toBe(1);
    expect(diff.added.length).toBe(1);
    expect(diff.removed.length).toBe(0);
    expect(diff.savingsPercent).toBeGreaterThan(85);
  });

  it('interpolates nested macro template variables', () => {
    expect(interpolateTemplate('Hello {{user.name}} #{{idx}}', { user: { name: 'FLASH' }, idx: 7 })).toBe('Hello FLASH #7');
  });
});
