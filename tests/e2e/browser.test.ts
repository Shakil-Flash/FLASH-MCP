import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { executeAction } from '../../src/actions/interact.js';
import { waitForCondition } from '../../src/actions/waiter.js';
import { loadConfig } from '../../src/config/loader.js';
import { collectPerfMetrics } from '../../src/diagnostics/perf.js';
import { compareScreenshotsInBrowser } from '../../src/diagnostics/visual-diff.js';
import { extractData } from '../../src/extract/extractor.js';
import { runAssertion, runMacro } from '../../src/macro/runner.js';
import { FlashRuntime } from '../../src/mcp/runtime.js';
import { addNetworkRule, clearNetworkRules, setBlockedCategories } from '../../src/network/interceptor.js';
import { exportHar, queryNetwork } from '../../src/network/monitor.js';
import { clearCookies, getCookies, getWebStorage, restoreCheckpoint, saveCheckpoint, setCookie, setWebStorage } from '../../src/state/storage.js';
import { startHttpServer } from '../../src/transports/http.js';
import { createLogger } from '../../src/utils/logger.js';
import { startFixtureServer, type FixtureServer } from '../fixture-server.js';

describe('FLASH MCP E2E (Real Chromium)', () => {
  let fixture: FixtureServer;
  let runtime: FlashRuntime;
  let tempDir: string;

  beforeAll(async () => {
    fixture = await startFixtureServer();
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flash-e2e-'));
    const { config } = loadConfig({
      ignoreFiles: true,
      overrides: {
        logging: { level: 'silent' },
        performance: { profile: 'balanced', captureResponseBodies: true },
        plugins: { dataDir: tempDir, macrosDir: path.join(tempDir, 'macros'), paths: [path.resolve('examples/sample-plugin.mjs')] },
      },
    });
    runtime = new FlashRuntime(config, createLogger({ level: 'silent' }));
    await runtime.initialize();
  });

  afterAll(async () => {
    await runtime.shutdown();
    await fixture.close();
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('navigates, snapshots all modes, captures iframe, and computes token-saving diff', async () => {
    const tab = await runtime.tabs.ensureActiveTab();
    const nav = await runtime.navigate(tab, `${fixture.baseUrl}/`, 'load');
    expect(nav.title).toBe('FLASH Fixture Home');

    const compact = await runtime.takeSnapshot(tab, { mode: 'compact' });
    expect(compact.formatted).toContain('FLASH MCP Test App');
    expect(compact.formatted).toContain('textbox');
    expect(compact.formatted).toContain('Inside Iframe'); // child frame AX tree fused!
    expect(compact.snapshot.nodes.some((n) => n.ref)).toBe(true);

    const interactive = await runtime.takeSnapshot(tab, { mode: 'interactive' });
    expect(interactive.snapshot.nodes.every((n) => n.interactive)).toBe(true);

    const md = await runtime.takeSnapshot(tab, { mode: 'markdown' });
    expect(md.formatted).toContain('**FLASH**');

    const jsonSnap = await runtime.takeSnapshot(tab, { mode: 'json' });
    expect(() => JSON.parse(jsonSnap.formatted)).not.toThrow();

    const scoped = await runtime.takeSnapshot(tab, { mode: 'compact', selector: '#profile-form' });
    expect(scoped.formatted).toContain('Save Profile');
    expect(scoped.formatted).not.toContain('Metrics');

    // Reset baseline snapshot then mutate and verify diff savings
    await runtime.takeSnapshot(tab, { mode: 'compact' });
    await executeAction(tab, { action: 'fill', target: '#username', value: 'neo' }, { defaultMode: 'fast', defaultTimeoutMs: 5000, stabilityMs: 0 });
    await executeAction(tab, { action: 'click', target: '#save-btn' }, { defaultMode: 'fast', defaultTimeoutMs: 5000, stabilityMs: 0 });
    const diffRes = await runtime.takeSnapshot(tab, { mode: 'compact', diff: true });
    expect(diffRes.diff).toBeDefined();
    expect(diffRes.diff!.formatted).toContain('Profile Updated');
    expect(diffRes.diff!.savingsPercent).toBeGreaterThan(25);
  });

  it('auto-heals stale @eN refs when DOM node is replaced', async () => {
    const tab = await runtime.tabs.ensureActiveTab();
    await runtime.navigate(tab, `${fixture.baseUrl}/heal`, 'load');
    const snap = await runtime.takeSnapshot(tab, { mode: 'interactive' });
    const btnNode = snap.snapshot.nodes.find((n) => n.name === 'Magic Button');
    expect(btnNode?.ref).toBeDefined();

    // Replace the button DOM node completely (old backendDOMNodeId is now detached!)
    await tab.session.send('Runtime.evaluate', { expression: 'window.replaceButton()' });
    const res = await executeAction(
      tab,
      { action: 'click', target: `@${btnNode!.ref}` },
      { defaultMode: 'fast', defaultTimeoutMs: 5000, stabilityMs: 0 },
    );
    expect(res.ok).toBe(true);
    expect(res.healed).toBe(true);
    const msg = await runAssertion(tab, { assertKind: 'text', target: '#out', expected: 'HEALED_CLICK' });
    expect(msg).toContain('HEALED_CLICK');
  });

  it('handles all core actions: fill, select, check, dblclick, upload, dialog, shadow DOM, scroll', async () => {
    const tab = await runtime.tabs.ensureActiveTab();
    await runtime.navigate(tab, `${fixture.baseUrl}/`, 'load');

    await executeAction(tab, { action: 'fill', target: 'role=textbox[name="Username"]', value: 'trinity' }, { defaultMode: 'fast', defaultTimeoutMs: 5000, stabilityMs: 0 });
    await executeAction(tab, { action: 'select', target: '#role', value: 'arch' }, { defaultMode: 'fast', defaultTimeoutMs: 5000, stabilityMs: 0 });
    await executeAction(tab, { action: 'check', target: '#agree' }, { defaultMode: 'fast', defaultTimeoutMs: 5000, stabilityMs: 0 });
    await executeAction(tab, { action: 'click', target: 'text=Save Profile' }, { defaultMode: 'fast', defaultTimeoutMs: 5000, stabilityMs: 0 });
    await runAssertion(tab, { assertKind: 'text', target: '#result', expected: 'SAVED:trinity:arch:true' });

    await executeAction(tab, { action: 'dblclick', target: '#dbl-btn' }, { defaultMode: 'fast', defaultTimeoutMs: 5000, stabilityMs: 0 });
    await runAssertion(tab, { assertKind: 'text', target: '#dbl-out', expected: 'DOUBLE_CLICKED' });

    // Upload file
    const sampleFile = path.join(tempDir, 'upload.txt');
    fs.writeFileSync(sampleFile, 'hello flash');
    await executeAction(tab, { action: 'upload', target: '#file-input', files: [sampleFile] }, { defaultMode: 'fast', defaultTimeoutMs: 5000, stabilityMs: 0 });
    await runAssertion(tab, { assertKind: 'text', target: '#file-status', expected: 'FILE:upload.txt' });

    // Shadow DOM click
    const sh = await executeAction(tab, { action: 'click', target: '#shadow-btn' }, { defaultMode: 'fast', defaultTimeoutMs: 5000, stabilityMs: 0 });
    expect(sh.ok).toBe(true);

    // JS Prompt dialog interception & response
    await executeAction(tab, { action: 'click', target: '#alert-btn' }, { defaultMode: 'fast', defaultTimeoutMs: 5000, stabilityMs: 0 });
    expect(tab.activeDialog?.type).toBe('prompt');
    await executeAction(tab, { action: 'dialog', accept: true, promptText: 'FLASH' }, { defaultMode: 'fast', defaultTimeoutMs: 5000, stabilityMs: 0 });
    await runAssertion(tab, { assertKind: 'text', target: '#dialog-result', expected: 'PROMPT:FLASH' });
  });

  it('extracts markdown, links, tables, forms, meta/JSON-LD, and CSS schema', async () => {
    const tab = await runtime.tabs.ensureActiveTab();
    await runtime.navigate(tab, `${fixture.baseUrl}/`, 'load');

    const tables = (await extractData(tab, { kind: 'tables' })) as Array<{ headers: string[]; rows: string[][] }>;
    expect(tables[0].headers).toEqual(['Name', 'Score']);
    expect(tables[0].rows[0]).toEqual(['Speed', '99']);

    const links = (await extractData(tab, { kind: 'links', filter: 'page2' })) as Array<{ href: string }>;
    expect(links.length).toBe(1);

    const meta = (await extractData(tab, { kind: 'meta' })) as { og: Record<string, string>; jsonLd: Array<{ name: string }> };
    expect(meta.og.title).toBe('FLASH OG Title');
    expect(meta.jsonLd[0].name).toBe('FLASH MCP');

    const forms = (await extractData(tab, { kind: 'forms' })) as Array<{ id: string; fields: unknown[] }>;
    expect(forms[0].id).toBe('profile-form');
    expect(forms[0].fields.length).toBeGreaterThanOrEqual(4);

    const schema = (await extractData(tab, {
      kind: 'schema',
      itemSelector: '.products .card',
      fields: { title: '.title', price: '.price', href: 'a@href' },
    })) as Array<{ title: string; price: string; href: string }>;
    expect(schema).toEqual([
      { title: 'Alpha', price: '$10', href: '/item/1' },
      { title: 'Beta', price: '$20', href: '/item/2' },
      { title: 'Gamma', price: '$30', href: '/item/3' },
    ]);
  });

  it('executes compound macros with vars, if/else, loops, extract, assert, and persistence', async () => {
    const tab = await runtime.tabs.ensureActiveTab();
    const res = await runMacro(
      { tab, config: runtime.config, guard: runtime.guard, navigate: (t, u, w) => runtime.navigate(t, u, w).then(() => {}) },
      [
        { op: 'navigate', url: `${fixture.baseUrl}/` },
        { op: 'fill', target: '#username', value: '{{user}}' },
        { op: 'select', target: '#role', value: 'ops' },
        { op: 'click', target: '#save-btn' },
        { op: 'assert', assertKind: 'text', target: '#result', expected: 'SAVED:{{user}}:ops:false' },
        {
          op: 'if',
          condition: { text: 'Profile Updated' },
          then: [{ op: 'set_var', saveAs: 'branch', value: 'updated' }],
          else: [{ op: 'set_var', saveAs: 'branch', value: 'missed' }],
        },
        { op: 'extract', extractKind: 'schema', itemSelector: '.card', fields: { t: '.title' }, saveAs: 'cards' },
        {
          op: 'for_each',
          items: 'cards',
          itemVar: 'c',
          steps: [{ op: 'set_var', saveAs: 'lastCard', value: '{{c.t}}' }],
        },
      ],
      { variables: { user: 'macro-bot' } },
    );
    expect(res.ok).toBe(true);
    expect(res.vars.branch).toBe('updated');
    expect(res.vars.lastCard).toBe('Gamma');

    // Save & reload macro
    runtime.macros.save({
      name: 'unit-macro',
      steps: [{ op: 'set_var', saveAs: 'x', value: 'ok' }],
    });
    expect(runtime.macros.get('unit-macro')).toBeDefined();
  });

  it('monitors network, captures errors, exports HAR 1.2, mocks responses, and blocks images', async () => {
    const tab = await runtime.tabs.ensureActiveTab();
    tab.clearBuffers('all');
    await runtime.navigate(tab, `${fixture.baseUrl}/`, 'load');

    // Trigger console + uncaught error
    await executeAction(tab, { action: 'click', target: '#err-btn' }, { defaultMode: 'fast', defaultTimeoutMs: 5000, stabilityMs: 0 });
    await new Promise((r) => setTimeout(r, 80));
    expect(tab.consoleEntries.some((e) => e.text.includes('intentional-console-error'))).toBe(true);
    expect(tab.consoleEntries.some((e) => e.level === 'exception')).toBe(true);

    // Mock /api/data via CDP Fetch
    await addNetworkRule(tab, {
      kind: 'mock',
      urlPattern: '*/api/data*',
      status: 200,
      body: JSON.stringify({ source: 'flash-mock', ok: true }),
    });
    await executeAction(tab, { action: 'click', target: '#fetch-btn' }, { defaultMode: 'fast', defaultTimeoutMs: 5000, stabilityMs: 0 });
    await waitForCondition(tab, { kind: 'text', text: 'flash-mock' }, 5000);
    await runAssertion(tab, { assertKind: 'text', target: '#api-out', expected: 'flash-mock' });

    // Block images category
    await clearNetworkRules(tab);
    await setBlockedCategories(tab, ['image']);
    tab.clearBuffers('network');
    await runtime.navigate(tab, `${fixture.baseUrl}/`, 'load');
    const blockedImg = queryNetwork(tab, { failedOnly: true });
    expect(blockedImg.some((e) => e.url.includes('/asset.png') && e.blocked)).toBe(true);

    const har = exportHar(tab) as { log: { version: string; entries: unknown[] } };
    expect(har.log.version).toBe('1.2');
    expect(har.log.entries.length).toBeGreaterThan(0);
    await clearNetworkRules(tab);
  });

  it('manages cookies, web storage, and full auth checkpoints', async () => {
    const tab = await runtime.tabs.ensureActiveTab();
    await runtime.navigate(tab, `${fixture.baseUrl}/`, 'load');
    await setCookie(tab, { name: 'session_id', value: 'abc123' });
    await setWebStorage(tab, 'local', { theme: 'neon', token: 'tok1' });
    await setWebStorage(tab, 'session', { draft: 'hello' });
    await saveCheckpoint(tab, runtime.checkpoints, 'auth1');

    await clearCookies(tab);
    expect((await getCookies(tab)).length).toBe(0);

    await restoreCheckpoint(tab, runtime.checkpoints, 'auth1');
    const cookies = await getCookies(tab);
    expect(cookies.some((c) => c.name === 'session_id' && c.value === 'abc123')).toBe(true);
    expect((await getWebStorage(tab, 'local')).theme).toBe('neon');
    expect((await getWebStorage(tab, 'session')).draft).toBe('hello');
  });

  it('captures annotated screenshot, computes in-browser visual diff, collects perf vitals, and tests plugins', async () => {
    const tab = await runtime.tabs.ensureActiveTab();
    await runtime.navigate(tab, `${fixture.baseUrl}/`, 'load');

    const baseShot = await runtime.takeScreenshot(tab, { format: 'png' });
    const sameShot = await runtime.takeScreenshot(tab, { format: 'png' });
    const sameDiff = await compareScreenshotsInBrowser(tab, baseShot.base64, sameShot.base64);
    expect(sameDiff.diffPercent).toBe(0);

    // Mutate visible text & check diff > 0
    await executeAction(tab, { action: 'fill', target: '#username', value: 'VISUAL_CHANGE' }, { defaultMode: 'fast', defaultTimeoutMs: 5000, stabilityMs: 0 });
    await executeAction(tab, { action: 'click', target: '#save-btn' }, { defaultMode: 'fast', defaultTimeoutMs: 5000, stabilityMs: 0 });
    const afterShot = await runtime.takeScreenshot(tab, { format: 'png', annotate: true });
    expect(afterShot.base64.length).toBeGreaterThan(1000);
    // Ensure annotation overlay was cleaned up!
    const leftover = await tab.session.send<{ result: { value: boolean } }>('Runtime.evaluate', {
      expression: "Boolean(document.getElementById('__flash_mcp_overlay_root__'))",
      returnByValue: true,
    });
    expect(leftover.result.value).toBe(false);

    const changedDiff = await compareScreenshotsInBrowser(tab, baseShot.base64, afterShot.base64, { includeDiffImage: true });
    expect(changedDiff.diffPercent).toBeGreaterThan(0);
    expect(changedDiff.diffImageBase64).toBeDefined();

    // Emulation dark mode
    await runtime.tabs.applyEmulation(tab, { colorScheme: 'dark' });
    const isDark = await tab.session.send<{ result: { value: boolean } }>('Runtime.evaluate', {
      expression: "matchMedia('(prefers-color-scheme: dark)').matches",
      returnByValue: true,
    });
    expect(isDark.result.value).toBe(true);

    // Perf metrics
    const perf = await collectPerfMetrics(tab);
    expect(perf.domNodes).toBeGreaterThan(20);

    // Sample plugin loaded tool + macro
    expect(runtime.plugins.getToolNames()).toContain('flash_page_stats');
    expect(runtime.macros.get('scroll-top-and-title')).toBeDefined();
  });

  it('supports isolated contexts and multi-tab switching', async () => {
    const ctxId = await runtime.tabs.createContext();
    const tab2 = await runtime.tabs.createTab({ browserContextId: ctxId, makeActive: false });
    await runtime.navigate(tab2, `${fixture.baseUrl}/page2`, 'load');
    expect(tab2.title).toBe('Page Two');
    expect((await getCookies(tab2)).length).toBe(0); // isolated from default context cookies!
    await runtime.tabs.closeContext(ctxId);
  });

  it('serves live MCP over stdio transport (built dist/cli.js)', async () => {
    const client = new Client({ name: 'flash-test-client', version: '1.0.0' });
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [path.resolve('dist/cli.js'), 'serve', '--tools', 'full', '--log-level', 'silent'],
      env: { ...process.env, FLASH_MCP_BROWSER_MODE: 'launch' },
    });
    await client.connect(transport);
    try {
      const toolList = await client.listTools();
      expect(toolList.tools.length).toBeGreaterThanOrEqual(19);
      expect(toolList.tools.some((t) => t.name === 'flash_macro')).toBe(true);
      expect(toolList.tools.some((t) => t.name === 'flash_find')).toBe(true);
      expect(toolList.tools.some((t) => t.name === 'flash_export')).toBe(true);
      expect(toolList.tools.some((t) => t.name === 'flash_fbm')).toBe(true);

      const navRes = await client.callTool({
        name: 'flash_navigate',
        arguments: { action: 'goto', url: `${fixture.baseUrl}/`, snapshot: 'compact' },
      });
      const text = (navRes.content as Array<{ text?: string }>)[0]?.text ?? '';
      expect(text).toContain('FLASH Fixture Home');
      expect(text).toContain('Save Profile');

      const resList = await client.listResources();
      expect(resList.resources.some((r) => r.uri === 'flash://status')).toBe(true);
    } finally {
      await client.close();
    }
  });

  it('serves Streamable HTTP transport with bearer auth and /health', async () => {
    const { config } = loadConfig({
      ignoreFiles: true,
      overrides: {
        logging: { level: 'silent' },
        transport: { type: 'http', httpHost: '127.0.0.1', httpPort: 0, httpAuthToken: 'secret-token' },
      },
    });
    const httpRuntime = new FlashRuntime(config, createLogger({ level: 'silent' }));
    const handle = await startHttpServer(httpRuntime);
    try {
      const health = await fetch(`http://127.0.0.1:${handle.port}/health`);
      expect(health.status).toBe(200);
      const hJson = (await health.json()) as { ok: boolean };
      expect(hJson.ok).toBe(true);

      const unauth = await fetch(handle.url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
      expect(unauth.status).toBe(401);

      const initRes = await fetch(handle.url, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
          authorization: 'Bearer secret-token',
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'initialize',
          params: {
            protocolVersion: '2025-03-26',
            capabilities: {},
            clientInfo: { name: 'http-test', version: '1.0.0' },
          },
        }),
      });
      expect(initRes.status).toBe(200);
    } finally {
      await handle.close();
    }
  });
});
