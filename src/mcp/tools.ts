import { z } from 'zod';
import { executeAction } from '../actions/interact.js';
import { executeOsApp } from '../actions/os-app.js';
import { executeOsClipboard } from '../actions/os-clipboard.js';
import { executeOsKeyboard } from '../actions/os-keyboard.js';
import { executeOsMouse } from '../actions/os-mouse.js';
import { executeOsNotify, releaseAllModifierKeys } from '../actions/os-notify.js';
import { executeOsOcr } from '../actions/os-ocr.js';
import { executeOsScreen } from '../actions/os-screen.js';
import { executeOsUi } from '../actions/os-ui.js';
import { executeOsWindow } from '../actions/os-window.js';
import { saveAuditHtmlReport } from '../diagnostics/html-report.js';
import { deleteMockProfile, listMockProfiles, loadMockProfile, saveMockProfile } from '../network/mock-store.js';
import { appendAuditLog, checkDesktopAppPolicy } from '../security/audit-log.js';
import { waitForCondition } from '../actions/waiter.js';
import { resolveEnabledTools } from '../config/defaults.js';
import {
  BlockCategorySchema,
  InteractionModeSchema,
  PerformanceProfileSchema,
  PostActionSnapshotSchema,
  SnapshotModeSchema,
  ToolPresetSchema,
} from '../config/schema.js';
import { discoverBrowserProfiles, launchBrowserProfile } from '../engine/profiles.js';
import { FbmClient } from '../bridge/fbm-client.js';
import { runPageAudit } from '../diagnostics/audit.js';
import { collectPerfMetrics } from '../diagnostics/perf.js';
import { compareScreenshotsInBrowser } from '../diagnostics/visual-diff.js';
import { exportMhtml, exportPdf } from '../export/exporter.js';
import { extractData } from '../extract/extractor.js';
import { compileMacroToPlaywright } from '../macro/codegen.js';
import { MacroStepSchema, MacroStepToolSchema, type MacroStep } from '../macro/schema.js';
import { runAssertion, runMacro } from '../macro/runner.js';
import { addNetworkRule, clearNetworkRules, removeNetworkRule, setBlockedCategories } from '../network/interceptor.js';
import { exportHar, getNetworkBody, networkEntryToCurl, queryNetwork, querySseEvents, queryWsFrames } from '../network/monitor.js';
import { findNodes } from '../snapshot/budget.js';
import {
  clearCookies,
  clearWebStorage,
  getCookies,
  getWebStorage,
  restoreCheckpoint,
  saveCheckpoint,
  setCookie,
  setWebStorage,
} from '../state/storage.js';
import { deleteVaultEntry, listVaultEntries, loadVaultEntry, saveVaultEntry } from '../state/vault.js';
import { FlashError } from '../utils/errors.js';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { formatError, formatSuccess, type ToolResponseMeta } from './format.js';
import {
  detectHumanHandoffWall,
  runDeployCheck,
  runSiteAudit,
  scoreYouTubeCandidate,
  type YouTubeCandidate,
} from './recipes.js';
import type { FlashRuntime } from './runtime.js';

type ToolPayload = {
  summary: string;
  data?: unknown;
  extraText?: string;
  image?: { base64: string; mimeType: string };
};

export function registerAllTools(server: McpServer, runtime: FlashRuntime): string[] {
  const enabled = resolveEnabledTools(runtime.config, runtime.plugins.getToolNames());
  const registered: string[] = [];

  const register = <T extends z.ZodRawShape>(
    name: string,
    description: string,
    inputSchema: T,
    handler: (args: z.infer<z.ZodObject<T>>) => Promise<ToolPayload>,
  ) => {
    if (!enabled.has(name)) return;
    registered.push(name);
    server.registerTool(
      name,
      { description, inputSchema },
      (async (rawArgs: Record<string, unknown>): Promise<CallToolResult> => {
        const start = performance.now();
        const cdpBefore = runtime.getCdpCallCount();
        try {
          if (name !== 'flash_config' && name !== 'flash_debug') runtime.checkEmergencyStop();
          runtime.rateLimiter.check();
          runtime.resetIdleTimer();
          await runtime.plugins.runBeforeTool(name, rawArgs);

          const payload = await runtime.semaphore.run(async () =>
            handler(rawArgs as z.infer<z.ZodObject<T>>),
          );

          const durationMs = Math.round((performance.now() - start) * 10) / 10;
          const cdpCalls = Math.max(0, runtime.getCdpCallCount() - cdpBefore);
          const url = runtime.tabs.getActiveTabIfExists()?.url;
          const meta: ToolResponseMeta = { tool: name, durationMs, cdpCalls, url };

          const result = formatSuccess(payload, {
            format: runtime.config.snapshot.outputFormat,
            includeTelemetry: runtime.config.snapshot.includeTelemetry,
            maxResponseChars: runtime.config.security.maxResponseChars,
            meta,
          });

          runtime.recordTelemetry({
            tool: name,
            durationMs,
            cdpCalls,
            ok: true,
            tokens: meta.tokens,
            timestamp: Date.now(),
          });
          if (runtime.config.security.auditLog) {
            appendAuditLog({
              ts: new Date().toISOString(),
              tool: name,
              ok: true,
              durationMs,
              target: String(rawArgs.url ?? rawArgs.processName ?? rawArgs.title ?? rawArgs.name ?? rawArgs.target ?? url ?? ''),
            });
          }
          await runtime.plugins.runAfterTool(name, rawArgs, durationMs, true);
          return result;
        } catch (err) {
          const durationMs = Math.round((performance.now() - start) * 10) / 10;
          const cdpCalls = Math.max(0, runtime.getCdpCallCount() - cdpBefore);
          runtime.recordTelemetry({
            tool: name,
            durationMs,
            cdpCalls,
            ok: false,
            timestamp: Date.now(),
          });
          if (runtime.config.security.auditLog) {
            appendAuditLog({
              ts: new Date().toISOString(),
              tool: name,
              ok: false,
              durationMs,
              error: err instanceof Error ? err.message : String(err),
            });
          }
          await runtime.plugins.runOnError(name, err instanceof Error ? err : new Error(String(err)));
          return formatError(err, name, durationMs);
        }
      }) as never,
    );
  };

  // 0. flash_auto (one-shot autonomous tasks with visible moving cursor!)
  register(
    'flash_auto',
    'Autonomous one-shot browser tasks with visible moving mouse cursor: play_song, play_media (smart non-review ranking), download, search_and_open, site_audit, deploy_check, or human_handoff.',
    {
      task: z.enum(['play_song', 'play_media', 'download', 'search_and_open', 'site_audit', 'deploy_check', 'human_handoff']),
      query: z.string().optional().describe('Song/drama/movie name or search query'),
      url: z.string().optional().describe('Direct URL to download, audit, check, or open'),
      outputHtmlPath: z.string().optional().describe('Optional path to save standalone HTML report for site_audit'),
      expectedText: z.string().optional().describe('Optional text assertion for deploy_check'),
      target: z.string().optional().describe('Optional link/button selector to click for download'),
      newTab: z.boolean().default(true),
      tabId: z.string().optional(),
    },
    async (args) => {
      const readOnlySafe = args.task === 'site_audit' || args.task === 'deploy_check' || args.task === 'human_handoff';
      if (!readOnlySafe) runtime.guard.checkReadOnly(`auto:${args.task}`, true);
      const tab = args.newTab && !args.tabId && args.task !== 'human_handoff'
        ? await runtime.tabs.createTab({ url: 'about:blank' })
        : await runtime.resolveTab(args.tabId);
      const visualOn = runtime.config.performance.visualCursor && runtime.config.performance.cursorMode !== 'instant';
      const opts = {
        defaultMode: runtime.config.performance.cursorMode === 'demo' ? 'human' as const : runtime.config.performance.interactionMode,
        defaultTimeoutMs: runtime.config.performance.actionTimeoutMs,
        stabilityMs: runtime.config.performance.autoWaitStabilityMs,
        visualCursor: visualOn,
      };

      if (args.task === 'site_audit') {
        if (!args.url) throw new FlashError('INVALID_INPUT', 'site_audit requires `url`');
        const report = await runSiteAudit(runtime, tab, args.url);
        let savedHtmlPath: string | undefined;
        if (args.outputHtmlPath) {
          const shot = await runtime.takeScreenshot(tab, { format: 'jpeg', quality: 68 }).catch(() => null);
          savedHtmlPath = saveAuditHtmlReport(args.outputHtmlPath, report, {
            desktopBase64: shot?.base64,
          });
        }
        return {
          summary: `Site audit ${report.audit.score}/100 (A11y ${report.audit.a11yScore}, SEO ${report.audit.seoScore}, ${report.totalTransferKb} KB, ${report.placeholderLinks.length} placeholder link(s))${savedHtmlPath ? ` -> ${savedHtmlPath}` : ''}`,
          data: savedHtmlPath ? { ...report, htmlReportPath: savedHtmlPath } : report,
        };
      }

      if (args.task === 'deploy_check') {
        if (!args.url) throw new FlashError('INVALID_INPUT', 'deploy_check requires `url`');
        const check = await runDeployCheck(runtime, tab, args.url, args.expectedText);
        return {
          summary: `${check.ok ? 'PASS' : 'FAIL'}: ${check.url} (${check.httpStatus ?? 'n/a'}, ${check.loadMs}ms, ${check.consoleErrors.length} err)`,
          data: check,
        };
      }

      if (args.task === 'human_handoff') {
        if (args.url) await runtime.navigate(tab, args.url, 'domcontentloaded');
        const wall = await detectHumanHandoffWall(tab);
        return {
          summary: wall.blocked ? `Handoff needed (${wall.kind}): ${wall.reason}` : 'No login/CAPTCHA wall detected',
          data: { tabId: tab.id, url: tab.url, ...wall },
        };
      }

      if (args.task === 'play_song' || args.task === 'play_media') {
        const q = (args.query ?? '').trim();
        if (!q) throw new FlashError('INVALID_INPUT', `${args.task} requires \`query\``);
        const searchUrl = `https://www.youtube.com/results?search_query=${encodeURIComponent(q)}`;
        await runtime.navigate(tab, searchUrl, 'domcontentloaded');
        await waitForCondition(tab, { kind: 'selector', target: 'ytd-search ytd-video-renderer a#video-title', state: 'visible' }, 12000);
        const candRes = await tab.session.send<{ result?: { value?: YouTubeCandidate[] } }>('Runtime.evaluate', {
          expression: `Array.from(document.querySelectorAll('ytd-search ytd-video-renderer')).slice(0,10).map(v => ({
            title: (v.querySelector('#video-title')?.textContent || '').trim(),
            channel: (v.querySelector('#channel-name a')?.textContent || '').trim(),
            meta: (v.querySelector('#metadata-line')?.textContent || '').replace(/\\s+/g, ' ').trim(),
            href: v.querySelector('#video-title')?.getAttribute('href') || '',
          })).filter(x => x.title && x.href)`,
          returnByValue: true,
        });
        const scored = (candRes.result?.value ?? [])
          .map((c) => scoreYouTubeCandidate(c, q))
          .sort((a, b) => b.score - a.score);
        const pick = scored[0];
        const videoSel = pick
          ? `ytd-search ytd-video-renderer a#video-title[href=${JSON.stringify(pick.href)}]`
          : 'ytd-search ytd-video-renderer a#video-title';
        await executeAction(tab, { action: 'click', target: videoSel }, opts);
        await waitForCondition(tab, { kind: 'selector', target: 'video', state: 'attached' }, 8000).catch(() => undefined);
        const stateRes = await tab.session
          .send<{ result?: { value?: { title?: string; url?: string; paused?: boolean } } }>('Runtime.evaluate', {
            expression: `(() => {
              const v = document.querySelector('video');
              if (v && v.paused) v.play().catch(() => {});
              return { title: document.title, url: location.href, paused: v ? v.paused : null };
            })()`,
            returnByValue: true,
          })
          .catch(() => null);
        const info = stateRes?.result?.value ?? { url: tab.url, title: tab.title };
        return {
          summary: `Playing "${info.title || pick?.title || q}"`,
          data: { tabId: tab.id, ...info, picked: pick, runnerUps: scored.slice(1, 3) },
        };
      }

      if (args.task === 'download') {
        if (!runtime.config.security.allowDownloads) {
          throw new FlashError('SECURITY_BLOCKED', 'Downloads are disabled by security.allowDownloads=false');
        }
        const beforeCount = tab.downloads.length;
        if (runtime.config.security.downloadDir) {
          await tab.session
            .send('Browser.setDownloadBehavior', {
              behavior: 'allow',
              downloadPath: runtime.config.security.downloadDir,
              eventsEnabled: true,
            })
            .catch(() => undefined);
        }
        if (args.url) {
          const safeUrl = runtime.guard.checkNavigationUrl(args.url);
          if (args.target) {
            await runtime.navigate(tab, safeUrl, 'domcontentloaded');
            await executeAction(tab, { action: 'click', target: args.target }, opts);
          } else {
            await tab.session.send('Page.navigate', { url: safeUrl }).catch(() => undefined);
          }
        } else if (args.target) {
          await executeAction(tab, { action: 'click', target: args.target }, opts);
        } else {
          throw new FlashError('INVALID_INPUT', 'download requires `url` or `target`');
        }
        const start = Date.now();
        while (Date.now() - start < 8000 && tab.downloads.length === beforeCount) {
          await new Promise((r) => setTimeout(r, 150));
        }
        const latest = tab.downloads.length > beforeCount ? tab.downloads[tab.downloads.length - 1] : null;
        return {
          summary: latest
            ? `Download started: ${latest.suggestedFilename || latest.url}`
            : `Triggered download action on ${tab.url}`,
          data: { tabId: tab.id, download: latest, allDownloads: tab.downloads.slice(-5) },
        };
      }

      // search_and_open
      const q = (args.query ?? '').trim();
      if (!q) throw new FlashError('INVALID_INPUT', 'search_and_open requires `query`');
      const url = args.url
        ? runtime.guard.checkNavigationUrl(args.url)
        : `https://duckduckgo.com/?q=${encodeURIComponent(q)}`;
      await runtime.navigate(tab, url, 'domcontentloaded');
      const sel = args.target ?? 'a[data-testid="result-title-a"], h3 a, ytd-video-renderer a#video-title';
      await waitForCondition(tab, { kind: 'selector', target: sel, state: 'visible' }, 10000);
      await executeAction(tab, { action: 'click', target: sel }, opts);
      await waitForCondition(tab, { kind: 'load', state: 'domcontentloaded' }, 10000).catch(() => undefined);
      const title = await tab.refreshTitle();
      return {
        summary: `Opened "${title || tab.url}"`,
        data: { tabId: tab.id, url: tab.url, title },
      };
    },
  );

  // 1. flash_navigate
  register(
    'flash_navigate',
    'Navigate the browser tab (goto, back, forward, reload, wait_for) and optionally return a compact/interactive snapshot in the same round-trip.',
    {
      action: z.enum(['goto', 'back', 'forward', 'reload', 'wait_for']).default('goto'),
      url: z.string().optional().describe('Target URL for goto (supports bare domains like example.com)'),
      waitUntil: z.enum(['commit', 'domcontentloaded', 'load', 'networkidle']).optional(),
      ignoreCache: z.boolean().optional().describe('Bypass cache on reload'),
      waitText: z.string().optional().describe('Wait until text appears'),
      waitSelector: z.string().optional().describe('Wait until selector is visible'),
      waitMs: z.number().int().min(0).max(30000).optional(),
      snapshot: z.enum(['none', 'compact', 'interactive', 'markdown', 'full']).optional().describe('Include snapshot in same call'),
      tabId: z.string().optional(),
    },
    async (args) => {
      const tab = await runtime.resolveTab(args.tabId);
      const start = performance.now();
      let summary = '';
      let navData: Record<string, unknown> = {};

      if (args.action === 'goto') {
        if (!args.url) throw new FlashError('INVALID_INPUT', 'goto requires `url`');
        const res = await runtime.navigate(tab, args.url, args.waitUntil);
        summary = `Navigated to ${res.url} — "${res.title || '(untitled)'}"`;
        navData = res;
        if (runtime.config.logging.recordHistory) {
          runtime.macros.record({
            timestamp: Date.now(),
            tool: 'flash_navigate',
            step: { op: 'navigate', url: res.url },
            summary,
            durationMs: Math.round(performance.now() - start),
          });
        }
      } else if (args.action === 'back' || args.action === 'forward') {
        const hist = await tab.session.send<{
          currentIndex: number;
          entries: Array<{ id: number; url: string; title: string }>;
        }>('Page.getNavigationHistory');
        const delta = args.action === 'back' ? -1 : 1;
        const target = hist.entries[hist.currentIndex + delta];
        if (!target) throw new FlashError('ACTION_FAILED', `No history entry to go ${args.action}`);
        await tab.session.send('Page.navigateToHistoryEntry', { entryId: target.id });
        await waitForCondition(tab, { kind: 'load', state: args.waitUntil ?? 'domcontentloaded' }, runtime.config.performance.navigationTimeoutMs);
        tab.url = target.url;
        tab.title = await tab.refreshTitle();
        tab.refs.clear();
        tab.lastSnapshot = null;
        tab.lastSnapshotByMode.clear();
        summary = `Went ${args.action} to ${tab.url}`;
        navData = { url: tab.url, title: tab.title };
      } else if (args.action === 'reload') {
        await tab.session.send('Page.reload', { ignoreCache: Boolean(args.ignoreCache) });
        await waitForCondition(tab, { kind: 'load', state: args.waitUntil ?? 'domcontentloaded' }, runtime.config.performance.navigationTimeoutMs);
        tab.title = await tab.refreshTitle();
        tab.refs.clear();
        tab.lastSnapshot = null;
        tab.lastSnapshotByMode.clear();
        summary = `Reloaded ${tab.url}`;
        navData = { url: tab.url, title: tab.title };
      } else {
        if (args.waitSelector) {
          const w = await waitForCondition(tab, { kind: 'selector', target: args.waitSelector }, runtime.config.performance.actionTimeoutMs);
          summary = `Wait satisfied: ${w.detail}`;
          navData = w;
        } else if (args.waitText) {
          const w = await waitForCondition(tab, { kind: 'text', text: args.waitText }, runtime.config.performance.actionTimeoutMs);
          summary = `Wait satisfied: ${w.detail}`;
          navData = w;
        } else {
          const w = await waitForCondition(tab, { kind: 'timeout', ms: args.waitMs ?? 500 }, runtime.config.performance.actionTimeoutMs);
          summary = `Wait satisfied: ${w.detail}`;
          navData = w;
        }
      }

      if (tab.activeDialog) {
        summary += ` [OPEN DIALOG: ${tab.activeDialog.type} "${tab.activeDialog.message}"]`;
      }

      let extraText: string | undefined;
      if (args.snapshot && args.snapshot !== 'none') {
        const snap = await runtime.takeSnapshot(tab, { mode: args.snapshot });
        extraText = snap.formatted;
      }

      return { summary, data: navData, extraText };
    },
  );

  // 2. flash_snapshot
  register(
    'flash_snapshot',
    'Capture an ultra-compact semantic DOM+AX snapshot (including shadow DOM, iframes, and cross-origin OOPIFs) with stable @eN refs. Supports incremental diff mode, tokenBudget ranking, repeat collapsing, and prompt-injection sanitization.',
    {
      mode: SnapshotModeSchema.optional(),
      diff: z.boolean().optional().describe('Emit only +added/~changed/-removed vs last snapshot'),
      tokenBudget: z.number().int().min(50).max(50000).optional().describe('Auto-rank and fit nodes strictly inside token budget'),
      collapseRepeats: z.boolean().optional().describe('Collapse repetitive link/list/text runs'),
      sanitizePromptInjection: z.boolean().optional().describe('Strip hidden adversarial prompt-injection text'),
      wrapUntrusted: z.boolean().optional().describe('Wrap content inside untrusted-data boundary delimiters'),
      viewportOnly: z.boolean().optional(),
      selector: z.string().optional().describe('Scope snapshot to a CSS subtree'),
      frame: z.string().optional().describe('Scope snapshot to a specific frameId'),
      maxNodes: z.number().int().min(10).max(5000).optional(),
      maxChars: z.number().int().min(200).max(200000).optional(),
      tabId: z.string().optional(),
    },
    async (args) => {
      const tab = await runtime.resolveTab(args.tabId);
      const res = await runtime.takeSnapshot(tab, {
        mode: args.mode,
        diff: args.diff,
        tokenBudget: args.tokenBudget,
        collapseRepeats: args.collapseRepeats,
        sanitizePromptInjection: args.sanitizePromptInjection,
        wrapUntrusted: args.wrapUntrusted,
        viewportOnly: args.viewportOnly,
        selector: args.selector,
        frame: args.frame,
        maxNodes: args.maxNodes,
        maxChars: args.maxChars,
      });

      const dialogNote = tab.activeDialog ? ` | DIALOG: ${tab.activeDialog.type} "${tab.activeDialog.message}"` : '';
      const oopifNote = res.snapshot.oopifCount ? ` | ${res.snapshot.oopifCount} OOPIF(s)` : '';
      const sanNote =
        res.snapshot.sanitization && (res.snapshot.sanitization.hiddenNodesRemoved > 0 || res.snapshot.sanitization.suspiciousPhrases.length > 0)
          ? ` | SANITIZED(${res.snapshot.sanitization.hiddenNodesRemoved})`
          : '';
      const hintNote = res.adaptersHints.length ? `\nAdapter hints: ${res.adaptersHints.join(' | ')}` : '';
      const summary = res.diff
        ? `Snapshot DIFF (${res.diff.savingsPercent}% smaller, ~${res.diff.approxTokens} tok, ${res.snapshot.captureMs}ms)${dialogNote}${oopifNote}`
        : `Snapshot [${res.snapshot.mode}] (${res.snapshot.nodes.length} nodes, ~${res.snapshot.approxTokens} tok, ${res.snapshot.captureMs}ms)${oopifNote}${sanNote}${dialogNote}`;

      return {
        summary,
        extraText: res.formatted + hintNote,
        data: res.diff
          ? {
              mode: 'diff',
              savingsPercent: res.diff.savingsPercent,
              added: res.diff.added.length,
              changed: res.diff.changed.length,
              removed: res.diff.removed.length,
            }
          : {
              mode: res.snapshot.mode,
              nodes: res.snapshot.nodes.length,
              approxTokens: res.snapshot.approxTokens,
              refs: tab.refs.size(),
              ...(res.snapshot.collapsedCount ? { collapsedCount: res.snapshot.collapsedCount } : {}),
              ...(res.snapshot.budgetDropped ? { budgetDropped: res.snapshot.budgetDropped } : {}),
              ...(res.snapshot.oopifCount ? { oopifCount: res.snapshot.oopifCount } : {}),
              ...(res.snapshot.sanitization ? { sanitization: res.snapshot.sanitization } : {}),
            },
      };
    },
  );

  // 2b. flash_find (core+)
  register(
    'flash_find',
    'Fuzzy semantic element search across the current page AX+DOM tree returning ranked @eN refs without dumping the full snapshot.',
    {
      query: z.string().describe('Keywords, label, placeholder, or text to match'),
      role: z.string().optional().describe('Optional role filter e.g. button, textbox, link'),
      interactiveOnly: z.boolean().default(true),
      limit: z.number().int().min(1).max(50).default(10),
      refresh: z.boolean().optional().describe('Force fresh snapshot before searching'),
      tabId: z.string().optional(),
    },
    async (args) => {
      const tab = await runtime.resolveTab(args.tabId);
      if (args.refresh || !tab.lastSnapshot || tab.lastSnapshot.mode === 'markdown') {
        await runtime.takeSnapshot(tab, { mode: 'compact' });
      }
      const nodes = tab.lastSnapshot?.nodes ?? [];
      const hits = findNodes(nodes, args.query, {
        role: args.role,
        interactiveOnly: args.interactiveOnly,
        limit: args.limit,
      });
      const lines = hits.map(
        (h) => `${h.node.ref ? `[${h.node.ref}] ` : ''}${h.node.role} "${h.node.name}"${h.node.placeholder ? ` placeholder="${h.node.placeholder}"` : ''}${h.node.value ? ` val="${h.node.value}"` : ''} (score=${h.score})`,
      );
      return {
        summary: `Found ${hits.length} match(es) for "${args.query}"`,
        extraText: lines.join('\n') || 'No matching elements found.',
        data: hits.map((h) => ({
          score: h.score,
          ref: h.node.ref,
          role: h.node.role,
          name: h.node.name,
          value: h.node.value,
          href: h.node.href,
        })),
      };
    },
  );

  // 3. flash_act
  register(
    'flash_act',
    'Unified ultra-fast browser action tool (click, dblclick, right_click, hover, fill, type, press, select, check, uncheck, clear, focus, scroll, drag, upload, eval, dialog, wait_for). Returns optional inline delta snapshot in 1 round-trip.',
    {
      action: z.enum([
        'click',
        'dblclick',
        'right_click',
        'hover',
        'fill',
        'type',
        'press',
        'select',
        'check',
        'uncheck',
        'clear',
        'focus',
        'scroll',
        'drag',
        'upload',
        'eval',
        'dialog',
        'wait_for',
      ]),
      target: z.string().optional().describe('@eN ref, CSS selector, text=..., role=..., testid=..., or xpath=...'),
      toTarget: z.string().optional().describe('Destination target for drag'),
      value: z.string().optional(),
      values: z.array(z.string()).optional(),
      key: z.string().optional().describe('Key or chord e.g. Enter, Escape, Control+a'),
      expression: z.string().optional().describe('JS expression for eval or wait_for(js)'),
      direction: z.enum(['up', 'down', 'left', 'right', 'top', 'bottom']).optional(),
      deltaX: z.number().optional(),
      deltaY: z.number().optional(),
      files: z.array(z.string()).optional(),
      accept: z.boolean().optional(),
      promptText: z.string().optional(),
      waitState: z.enum(['visible', 'hidden', 'attached', 'text', 'url', 'idle', 'js', 'load', 'timeout']).optional(),
      mode: InteractionModeSchema.optional(),
      clearFirst: z.boolean().optional(),
      submit: z.boolean().optional(),
      force: z.boolean().optional(),
      snapshot: PostActionSnapshotSchema.optional().describe('Override post-action delta snapshot mode'),
      timeoutMs: z.number().int().min(100).max(120000).optional(),
      tabId: z.string().optional(),
    },
    async (args) => {
      runtime.guard.checkAction(args.action);
      const tab = await runtime.resolveTab(args.tabId);
      runtime.checkOriginActionAllowed(tab, args.action);
      const files = args.action === 'upload' && args.files ? runtime.guard.validateUploadPaths(args.files) : args.files;

      tab.markActionBoundary();
      const prevUrl = tab.url;

      const res = await executeAction(
        tab,
        { ...args, files },
        {
          defaultMode: runtime.config.performance.interactionMode,
          defaultTimeoutMs: args.timeoutMs ?? runtime.config.performance.actionTimeoutMs,
          stabilityMs: runtime.config.performance.autoWaitStabilityMs,
          visualCursor: runtime.config.performance.visualCursor,
        },
      );

      if (runtime.config.logging.recordHistory && args.action !== 'dialog') {
        runtime.macros.record({
          timestamp: Date.now(),
          tool: 'flash_act',
          step: {
            op: args.action,
            ...(args.target ? { target: args.target } : {}),
            ...(args.toTarget ? { toTarget: args.toTarget } : {}),
            ...(args.value !== undefined ? { value: args.value } : {}),
            ...(args.values ? { values: args.values } : {}),
            ...(args.key ? { key: args.key } : {}),
            ...(args.expression ? { expression: args.expression } : {}),
            ...(args.direction ? { direction: args.direction } : {}),
            ...(args.submit ? { submit: args.submit } : {}),
          },
          summary: res.message,
          durationMs: res.durationMs,
        });
      }

      const notes: string[] = [];
      if (tab.url !== prevUrl) notes.push(`URL changed: ${prevUrl} -> ${tab.url}`);
      if (tab.activeDialog) notes.push(`DIALOG OPEN (${tab.activeDialog.type}): "${tab.activeDialog.message}"`);
      const newErrors = tab.getNewErrorsSinceBoundary();
      if (newErrors.length > 0) {
        notes.push(`New errors (${newErrors.length}): ${newErrors.slice(0, 3).map((e) => e.text).join(' | ')}`);
      }

      const postMode = args.snapshot ?? runtime.config.snapshot.postActionSnapshot;
      let extraText: string | undefined;
      if (postMode !== 'none' && args.action !== 'eval' && args.action !== 'wait_for' && !tab.activeDialog) {
        const snapRes = await runtime.takeSnapshot(tab, {
          diff: postMode === 'diff',
          mode: postMode === 'interactive' ? 'interactive' : postMode === 'compact' ? 'compact' : undefined,
        });
        extraText = snapRes.formatted;
      } else if (res.data !== undefined && args.action === 'eval') {
        extraText = typeof res.data === 'string' ? res.data : JSON.stringify(res.data, null, 2);
      }

      if (notes.length > 0) {
        extraText = extraText ? `${notes.join('\n')}\n\n${extraText}` : notes.join('\n');
      }

      return { summary: res.message, data: res.data, extraText };
    },
  );

  // 4. flash_macro
  register(
    'flash_macro',
    'Execute multi-step browser workflows in ONE tool call (supports if/else, repeat, for_each, {{vars}}, retries, assertions, extract) or manage saved reusable macros and auto-recorded action history.',
    {
      mode: z.enum(['run', 'save', 'run_saved', 'list', 'delete', 'history', 'save_from_history', 'clear_history', 'export_playwright']).default('run'),
      name: z.string().optional(),
      description: z.string().optional(),
      steps: z.array(MacroStepToolSchema).optional(),
      variables: z.record(z.unknown()).optional(),
      stopOnError: z.boolean().optional(),
      dryRun: z.boolean().optional(),
      lastN: z.number().int().min(1).max(200).optional(),
      tabId: z.string().optional(),
    },
    async (args) => {
      const parseSteps = (raw: unknown): MacroStep[] =>
        z.array(MacroStepSchema).parse(
          (Array.isArray(raw) ? raw : []).map((s) => {
            if (s && typeof s === 'object' && 'itemsVar' in s && !('items' in s)) {
              const { itemsVar, ...rest } = s as Record<string, unknown>;
              return { ...rest, items: itemsVar };
            }
            return s;
          }),
        );
      switch (args.mode) {
        case 'list': {
          const list = runtime.macros.list();
          return {
            summary: `${list.length} saved macro(s)`,
            data: list,
          };
        }
        case 'delete': {
          if (!args.name) throw new FlashError('INVALID_INPUT', 'delete requires `name`');
          const ok = runtime.macros.delete(args.name);
          return { summary: ok ? `Deleted macro "${args.name}"` : `Macro "${args.name}" not found`, data: { ok } };
        }
        case 'history': {
          const hist = runtime.macros.getHistory(args.lastN ?? 30);
          return { summary: `${hist.length} recorded history item(s)`, data: hist };
        }
        case 'clear_history': {
          runtime.macros.clearHistory();
          return { summary: 'Cleared action history' };
        }
        case 'export_playwright': {
          let steps: MacroStep[] = [];
          let testName = args.name ?? 'flash recorded flow';
          let variables = args.variables;
          if (args.steps?.length) {
            steps = parseSteps(args.steps);
          } else if (args.name) {
            const saved = runtime.macros.get(args.name);
            if (!saved) throw new FlashError('MACRO_ERROR', `Saved macro "${args.name}" not found`);
            steps = saved.steps;
            variables = variables ?? saved.variables;
          } else {
            steps = runtime.macros
              .getHistory(args.lastN ?? 200)
              .map((h) => h.step)
              .filter((s): s is MacroStep => Boolean(s));
            testName = 'flash recorded session';
          }
          const code = compileMacroToPlaywright(steps, { name: testName, variables });
          return { summary: `Compiled ${steps.length} step(s) to Playwright TS`, extraText: code, data: { code, steps: steps.length } };
        }
        case 'save': {
          if (!args.name || !args.steps?.length) throw new FlashError('INVALID_INPUT', 'save requires `name` and `steps`');
          const saved = runtime.macros.save({
            name: args.name,
            description: args.description,
            variables: args.variables,
            steps: parseSteps(args.steps),
          });
          return { summary: `Saved macro "${saved.name}" (${saved.steps.length} steps)`, data: saved };
        }
        case 'save_from_history': {
          if (!args.name) throw new FlashError('INVALID_INPUT', 'save_from_history requires `name`');
          const saved = runtime.macros.saveFromHistory(args.name, {
            description: args.description,
            lastN: args.lastN,
          });
          return { summary: `Saved macro "${saved.name}" from history (${saved.steps.length} steps)`, data: saved };
        }
        case 'run_saved': {
          if (!args.name) throw new FlashError('INVALID_INPUT', 'run_saved requires `name`');
          const saved = runtime.macros.get(args.name);
          if (!saved) throw new FlashError('MACRO_ERROR', `Saved macro "${args.name}" not found`);
          const tab = await runtime.resolveTab(args.tabId);
          const result = await runMacro(
            { tab, config: runtime.config, guard: runtime.guard, navigate: (t, u, w) => runtime.navigate(t, u, w).then(() => {}) },
            saved.steps,
            {
              variables: { ...(saved.variables ?? {}), ...(args.variables ?? {}) },
              stopOnError: args.stopOnError,
              dryRun: args.dryRun,
            },
          );
          return {
            summary: `Macro "${saved.name}" ${result.ok ? 'OK' : 'FAILED'} (${result.executedSteps} executed, ${result.failedSteps} failed, ${result.durationMs}ms)`,
            data: result,
          };
        }
        case 'run': {
          if (!args.steps?.length) throw new FlashError('INVALID_INPUT', 'run requires non-empty `steps`');
          const tab = await runtime.resolveTab(args.tabId);
          const result = await runMacro(
            { tab, config: runtime.config, guard: runtime.guard, navigate: (t, u, w) => runtime.navigate(t, u, w).then(() => {}) },
            parseSteps(args.steps),
            { variables: args.variables, stopOnError: args.stopOnError, dryRun: args.dryRun },
          );
          return {
            summary: `Macro ${result.ok ? 'OK' : 'FAILED'} (${result.executedSteps} executed, ${result.failedSteps} failed, ${result.durationMs}ms)`,
            data: result,
          };
        }
      }
    },
  );

  // 5. flash_extract
  register(
    'flash_extract',
    'Extract clean structured data from the page in a single fast in-page pass: markdown, links, tables, forms, meta (OG/JSON-LD), CSS schema map, text, or html.',
    {
      kind: z.enum(['markdown', 'links', 'tables', 'forms', 'meta', 'schema', 'text', 'html']).default('markdown'),
      selector: z.string().optional(),
      filter: z.string().optional().describe('Regex filter for links'),
      limit: z.number().int().min(1).max(1000).optional(),
      itemSelector: z.string().optional().describe('Repeating item selector for schema extraction'),
      fields: z.record(z.string()).optional().describe('Map of fieldName -> CSS or selector@attr'),
      tabId: z.string().optional(),
    },
    async (args) => {
      const tab = await runtime.resolveTab(args.tabId);
      const data = await extractData(tab, args);
      const summary = `Extracted ${args.kind} from ${tab.url}`;
      if (typeof data === 'string') {
        return { summary, extraText: data };
      }
      return { summary, data };
    },
  );

  // 6. flash_screenshot
  register(
    'flash_screenshot',
    'Capture viewport, full-page, or element screenshots (png/jpeg/webp) with optional numbered @eN annotation overlay and in-browser Canvas visual pixel diff.',
    {
      format: z.enum(['png', 'jpeg', 'webp']).default('png'),
      quality: z.number().int().min(1).max(100).optional(),
      compact: z.boolean().optional().describe('Token-saver mode: automatically uses JPEG quality 65 to shrink vision tokens ~70%'),
      fullPage: z.boolean().optional(),
      selector: z.string().optional(),
      annotate: z.boolean().optional().describe('Overlay numbered @eN ref badges for visual grounding'),
      saveBaseline: z.string().optional().describe('Store screenshot under this baseline name for later diffing'),
      compareTo: z.string().optional().describe('Compare screenshot against a saved baseline name'),
      diffThreshold: z.number().int().min(0).max(255).optional(),
      tabId: z.string().optional(),
    },
    async (args) => {
      const tab = await runtime.resolveTab(args.tabId);
      const effFormat = args.compact ? 'jpeg' : args.format;
      const effQuality = args.compact ? (args.quality ?? 65) : args.quality;
      const shot = await runtime.takeScreenshot(tab, {
        format: effFormat,
        quality: effQuality,
        fullPage: args.fullPage,
        selector: args.selector,
        annotate: args.annotate,
      });

      if (args.saveBaseline) {
        tab.baselines.set(args.saveBaseline, {
          pngBase64: shot.base64,
          width: shot.width,
          height: shot.height,
          capturedAt: Date.now(),
        });
      }

      if (args.compareTo) {
        const baseline = tab.baselines.get(args.compareTo);
        if (!baseline) {
          throw new FlashError('INVALID_INPUT', `Baseline "${args.compareTo}" not found on tab ${tab.id}`);
        }
        const diff = await compareScreenshotsInBrowser(tab, baseline.pngBase64, shot.base64, {
          threshold: args.diffThreshold ?? 16,
          includeDiffImage: true,
        });
        return {
          summary: `Visual diff vs "${args.compareTo}": ${diff.diffPercent}% changed (${diff.diffPixels} px)`,
          data: { ...diff, diffImageBase64: undefined },
          image: diff.diffImageBase64 ? { base64: diff.diffImageBase64, mimeType: 'image/png' } : undefined,
        };
      }

      return {
        summary: `Screenshot captured (${shot.width}x${shot.height} ${args.format}${args.annotate ? ', annotated' : ''}${args.saveBaseline ? `, saved baseline "${args.saveBaseline}"` : ''})`,
        image: { base64: shot.base64, mimeType: shot.mimeType },
      };
    },
  );

  // 7. flash_tabs
  register(
    'flash_tabs',
    'Manage browser tabs, isolated incognito BrowserContexts, and device/media/geo/network emulation.',
    {
      action: z.enum(['list', 'new', 'switch', 'close', 'new_context', 'close_context', 'emulate']).default('list'),
      tabId: z.string().optional(),
      url: z.string().optional(),
      browserContextId: z.string().optional(),
      clearViewport: z.boolean().optional().describe('Clear any forced viewport override and restore native window size'),
      viewport: z
        .object({
          width: z.number().int().min(200).max(7680),
          height: z.number().int().min(200).max(4320),
          deviceScaleFactor: z.number().min(0.5).max(4).optional(),
          mobile: z.boolean().optional(),
        })
        .optional(),
      colorScheme: z.enum(['light', 'dark', 'no-preference']).optional(),
      userAgent: z.string().optional(),
      timezone: z.string().optional(),
      locale: z.string().optional(),
      geolocation: z.object({ latitude: z.number(), longitude: z.number(), accuracy: z.number().optional() }).optional(),
      offline: z.boolean().optional(),
      networkPreset: z.enum(['none', 'slow-3g', 'fast-3g', '4g', 'offline']).optional(),
      cpuThrottleRate: z.number().min(1).max(20).optional(),
      reducedMotion: z.boolean().optional(),
    },
    async (args) => {
      switch (args.action) {
        case 'list': {
          const tabs = await runtime.tabs.listTabs();
          return { summary: `${tabs.length} open tab(s)`, data: { tabs, contexts: runtime.tabs.listContexts() } };
        }
        case 'new': {
          const safeUrl = args.url ? runtime.guard.checkNavigationUrl(args.url) : 'about:blank';
          const tab = await runtime.tabs.createTab({ url: 'about:blank', browserContextId: args.browserContextId });
          if (safeUrl !== 'about:blank') await runtime.navigate(tab, safeUrl);
          return { summary: `Opened tab ${tab.id} (${tab.url})`, data: { tabId: tab.id, url: tab.url, browserContextId: tab.browserContextId } };
        }
        case 'switch': {
          if (!args.tabId) throw new FlashError('INVALID_INPUT', 'switch requires `tabId`');
          const tab = runtime.tabs.switchTab(args.tabId);
          return { summary: `Switched to tab ${tab.id} (${tab.url})` };
        }
        case 'close': {
          const id = args.tabId ?? runtime.tabs.getActiveTabIfExists()?.id;
          if (!id) throw new FlashError('TAB_NOT_FOUND', 'No tab to close');
          await runtime.tabs.closeTab(id);
          return { summary: `Closed tab ${id}` };
        }
        case 'new_context': {
          const browserContextId = await runtime.tabs.createContext();
          return { summary: `Created isolated browser context ${browserContextId}`, data: { browserContextId } };
        }
        case 'close_context': {
          if (!args.browserContextId) throw new FlashError('INVALID_INPUT', 'close_context requires `browserContextId`');
          await runtime.tabs.closeContext(args.browserContextId);
          return { summary: `Closed browser context ${args.browserContextId}` };
        }
        case 'emulate': {
          const tab = await runtime.resolveTab(args.tabId);
          if (args.clearViewport) {
            await tab.session.send('Emulation.clearDeviceMetricsOverride').catch(() => undefined);
            delete tab.emulation.width;
            delete tab.emulation.height;
            delete tab.emulation.deviceScaleFactor;
            delete tab.emulation.mobile;
          }
          await runtime.tabs.applyEmulation(tab, {
            width: args.clearViewport ? undefined : args.viewport?.width,
            height: args.clearViewport ? undefined : args.viewport?.height,
            deviceScaleFactor: args.clearViewport ? undefined : args.viewport?.deviceScaleFactor,
            mobile: args.clearViewport ? undefined : args.viewport?.mobile,
            colorScheme: args.colorScheme,
            userAgent: args.userAgent,
            timezone: args.timezone,
            locale: args.locale,
            geolocation: args.geolocation,
            offline: args.offline,
            networkPreset: args.networkPreset,
            cpuThrottleRate: args.cpuThrottleRate,
            reducedMotion: args.reducedMotion,
          });
          return { summary: `Updated emulation on tab ${tab.id}`, data: tab.emulation };
        }
      }
    },
  );

  // 8. flash_debug
  register(
    'flash_debug',
    'Inspect console logs, runtime errors, redacted network requests, WebSocket/SSE streams, response bodies, cURL export, HAR 1.2 export, Core Web Vitals, A11y/SEO audit, and FLASH MCP latency telemetry.',
    {
      action: z.enum(['console', 'errors', 'network', 'network_body', 'ws', 'sse', 'curl', 'audit', 'perf', 'har', 'telemetry', 'clear']).default('errors'),
      requestId: z.string().optional(),
      urlPattern: z.string().optional(),
      method: z.string().optional(),
      status: z.number().int().optional(),
      failedOnly: z.boolean().optional(),
      resourceType: z.string().optional(),
      direction: z.enum(['created', 'sent', 'received', 'closed', 'error']).optional(),
      eventName: z.string().optional(),
      level: z.enum(['all', 'error', 'warn', 'info', 'log', 'debug', 'exception']).optional(),
      limit: z.number().int().min(1).max(500).optional(),
      clearKind: z.enum(['all', 'network', 'console', 'ws', 'sse']).optional(),
      tabId: z.string().optional(),
    },
    async (args) => {
      if (args.action === 'telemetry') {
        const tel = runtime.getTelemetrySummary();
        return { summary: `Telemetry: ${tel.totalCalls} calls, avg ${tel.avgLatencyMs}ms, p95 ${tel.p95LatencyMs}ms`, data: tel };
      }
      const tab = await runtime.resolveTab(args.tabId);
      const limit = args.limit ?? 50;

      switch (args.action) {
        case 'clear': {
          tab.clearBuffers(args.clearKind ?? 'all');
          return { summary: `Cleared ${args.clearKind ?? 'all'} buffers on ${tab.id}` };
        }
        case 'console': {
          let entries = tab.consoleEntries;
          if (args.level && args.level !== 'all') {
            entries = entries.filter((e) => e.level === args.level);
          }
          const slice = entries.slice(-limit);
          return { summary: `${slice.length} console entry(ies)`, data: slice };
        }
        case 'errors': {
          const consoleErrors = tab.consoleEntries.filter((e) => e.level === 'error' || e.level === 'exception').slice(-limit);
          const netErrors = queryNetwork(tab, { failedOnly: true, limit });
          return {
            summary: `${consoleErrors.length} console/JS error(s), ${netErrors.length} failed/4xx+ request(s)`,
            data: { consoleErrors, networkErrors: netErrors },
          };
        }
        case 'network': {
          const entries = queryNetwork(tab, {
            urlPattern: args.urlPattern,
            method: args.method,
            status: args.status,
            failedOnly: args.failedOnly,
            resourceType: args.resourceType,
            limit,
          });
          return { summary: `${entries.length} network request(s)`, data: entries };
        }
        case 'network_body': {
          if (!args.requestId) throw new FlashError('INVALID_INPUT', 'network_body requires `requestId`');
          const body = await getNetworkBody(tab, args.requestId, runtime.config.performance.maxResponseBodyBytes);
          return { summary: `Response body for ${body.url} (${body.body.length} chars)`, data: body };
        }
        case 'ws': {
          const frames = queryWsFrames(tab, {
            urlPattern: args.urlPattern,
            direction: args.direction,
            limit,
          });
          return { summary: `${frames.length} WebSocket frame(s)`, data: frames };
        }
        case 'sse': {
          const events = querySseEvents(tab, {
            urlPattern: args.urlPattern,
            eventName: args.eventName,
            limit,
          });
          return { summary: `${events.length} SSE event(s)`, data: events };
        }
        case 'curl': {
          const entry = args.requestId
            ? tab.networkEntries.find((e) => e.requestId === args.requestId)
            : queryNetwork(tab, { urlPattern: args.urlPattern, method: args.method, limit: 1 })[0];
          if (!entry) throw new FlashError('NETWORK_ERROR', 'No matching network request found for cURL export');
          const cmd = networkEntryToCurl(entry);
          return { summary: `cURL for ${entry.method} ${entry.url}`, extraText: cmd, data: { curl: cmd } };
        }
        case 'audit': {
          const report = await runPageAudit(tab);
          return {
            summary: `Audit score ${report.score}/100 (a11y=${report.a11yScore}, seo=${report.seoScore}, ${report.issueCount} issue(s))`,
            data: report,
          };
        }
        case 'perf': {
          const metrics = await collectPerfMetrics(tab);
          return {
            summary: `Perf: TTFB=${metrics.ttfbMs ?? '?'}ms DCL=${metrics.domContentLoadedMs ?? '?'}ms Load=${metrics.loadMs ?? '?'}ms DOM=${metrics.domNodes}`,
            data: metrics,
          };
        }
        case 'har': {
          const har = exportHar(tab);
          return { summary: `Exported HAR 1.2 (${tab.networkEntries.length} entries)`, data: har };
        }
      }
    },
  );

  // 9. flash_network (standard+)
  register(
    'flash_network',
    'Control browser network traffic via CDP Fetch: block resource categories (image/font/media/stylesheet/tracker), block URL globs, mock responses, or inject request headers.',
    {
      action: z.enum([
        'block_categories',
        'block_url',
        'mock',
        'headers',
        'list_rules',
        'remove_rule',
        'clear_rules',
        'mock_save',
        'mock_load',
        'mock_list',
        'mock_delete',
      ]),
      categories: z.array(BlockCategorySchema).optional(),
      urlPattern: z.string().optional(),
      resourceTypes: z.array(z.string()).optional(),
      status: z.number().int().min(100).max(599).optional(),
      body: z.string().optional(),
      contentType: z.string().optional(),
      headers: z.record(z.string()).optional(),
      ruleId: z.string().optional(),
      name: z.string().optional().describe('Named persistent mock suite for mock_save/mock_load/mock_delete'),
      tabId: z.string().optional(),
    },
    async (args) => {
      runtime.guard.checkReadOnly(`network:${args.action}`, args.action !== 'list_rules' && args.action !== 'mock_list');
      if (args.action === 'mock_list') {
        const list = listMockProfiles();
        return { summary: `${list.length} saved mock suite(s)`, data: list };
      }
      if (args.action === 'mock_delete') {
        if (!args.name) throw new FlashError('INVALID_INPUT', 'mock_delete requires `name`');
        const ok = deleteMockProfile(args.name);
        return { summary: ok ? `Deleted mock suite "${args.name}"` : `Mock suite "${args.name}" not found` };
      }
      const tab = await runtime.resolveTab(args.tabId);

      switch (args.action) {
        case 'mock_save': {
          if (!args.name) throw new FlashError('INVALID_INPUT', 'mock_save requires `name`');
          const rules = tab.networkRules.map(({ id: _id, ...rest }) => rest);
          const saved = saveMockProfile(args.name, rules);
          return { summary: `Saved mock suite "${saved.name}" (${saved.rules.length} rules)`, data: saved };
        }
        case 'mock_load': {
          if (!args.name) throw new FlashError('INVALID_INPUT', 'mock_load requires `name`');
          const prof = loadMockProfile(args.name);
          for (const r of prof.rules) await addNetworkRule(tab, r);
          return { summary: `Loaded mock suite "${prof.name}" (${prof.rules.length} rules)` };
        }
        case 'list_rules':
          return {
            summary: `${tab.networkRules.length} rule(s), blocked categories: [${Array.from(tab.blockedCategories).join(', ')}]`,
            data: { rules: tab.networkRules, blockedCategories: Array.from(tab.blockedCategories) },
          };
        case 'block_categories':
          await setBlockedCategories(tab, args.categories ?? []);
          return { summary: `Blocking categories: [${(args.categories ?? []).join(', ')}]` };
        case 'block_url': {
          if (!args.urlPattern) throw new FlashError('INVALID_INPUT', 'block_url requires `urlPattern`');
          const rule = await addNetworkRule(tab, {
            kind: 'block',
            urlPattern: args.urlPattern,
            resourceTypes: args.resourceTypes,
          });
          return { summary: `Added block rule ${rule.id} for "${rule.urlPattern}"`, data: rule };
        }
        case 'mock': {
          if (!args.urlPattern) throw new FlashError('INVALID_INPUT', 'mock requires `urlPattern`');
          const rule = await addNetworkRule(tab, {
            kind: 'mock',
            urlPattern: args.urlPattern,
            resourceTypes: args.resourceTypes,
            status: args.status ?? 200,
            body: args.body ?? '',
            contentType: args.contentType ?? 'application/json; charset=utf-8',
            headers: args.headers,
          });
          return { summary: `Added mock rule ${rule.id} (${rule.status}) for "${rule.urlPattern}"`, data: rule };
        }
        case 'headers': {
          if (!args.urlPattern || !args.headers) throw new FlashError('INVALID_INPUT', 'headers requires `urlPattern` and `headers`');
          const rule = await addNetworkRule(tab, {
            kind: 'headers',
            urlPattern: args.urlPattern,
            headers: args.headers,
          });
          return { summary: `Added header rewrite rule ${rule.id} for "${rule.urlPattern}"`, data: rule };
        }
        case 'remove_rule': {
          if (!args.ruleId) throw new FlashError('INVALID_INPUT', 'remove_rule requires `ruleId`');
          const ok = await removeNetworkRule(tab, args.ruleId);
          return { summary: ok ? `Removed rule ${args.ruleId}` : `Rule ${args.ruleId} not found`, data: { ok } };
        }
        case 'clear_rules':
          await clearNetworkRules(tab);
          return { summary: `Cleared all network rules on ${tab.id}` };
      }
    },
  );

  // 10. flash_storage (standard+)
  register(
    'flash_storage',
    'Manage cookies, localStorage, sessionStorage, in-memory checkpoints, and encrypted local Session Vault (DPAPI CurrentUser on Windows, AES-256-GCM fallback).',
    {
      action: z.enum([
        'cookies_get',
        'cookies_set',
        'cookies_clear',
        'local_get',
        'local_set',
        'local_clear',
        'session_get',
        'session_set',
        'session_clear',
        'checkpoint_save',
        'checkpoint_restore',
        'checkpoint_list',
        'vault_save',
        'vault_load',
        'vault_list',
        'vault_delete',
      ]),
      urls: z.array(z.string()).optional(),
      cookie: z
        .object({
          name: z.string(),
          value: z.string(),
          url: z.string().optional(),
          domain: z.string().optional(),
          path: z.string().optional(),
          secure: z.boolean().optional(),
          httpOnly: z.boolean().optional(),
          sameSite: z.enum(['Strict', 'Lax', 'None']).optional(),
          expires: z.number().optional(),
        })
        .optional(),
      entries: z.record(z.string()).optional(),
      name: z.string().optional(),
      forceOrigin: z.boolean().optional().describe('Allow restoring vault entry on a different origin'),
      tabId: z.string().optional(),
    },
    async (args) => {
      const isMutation = !args.action.endsWith('_get') && args.action !== 'checkpoint_list' && args.action !== 'vault_list';
      runtime.guard.checkReadOnly(`storage:${args.action}`, isMutation);
      if (args.action === 'checkpoint_list') {
        const list = runtime.checkpoints.list();
        return { summary: `${list.length} checkpoint(s)`, data: list };
      }
      if (args.action === 'vault_list') {
        const list = listVaultEntries();
        return { summary: `${list.length} encrypted vault entry(s)`, data: list };
      }
      if (args.action === 'vault_delete') {
        if (!args.name) throw new FlashError('INVALID_INPUT', 'vault_delete requires `name`');
        const deleted = deleteVaultEntry(args.name);
        return { summary: deleted ? `Deleted vault "${args.name}"` : `Vault "${args.name}" not found` };
      }
      const tab = await runtime.resolveTab(args.tabId);
      switch (args.action) {
        case 'cookies_get': {
          const cookies = await getCookies(tab, args.urls);
          return { summary: `${cookies.length} cookie(s)`, data: cookies };
        }
        case 'cookies_set': {
          if (!args.cookie) throw new FlashError('INVALID_INPUT', 'cookies_set requires `cookie`');
          await setCookie(tab, args.cookie);
          return { summary: `Set cookie "${args.cookie.name}"` };
        }
        case 'cookies_clear':
          await clearCookies(tab);
          return { summary: 'Cleared cookies' };
        case 'local_get': {
          const data = await getWebStorage(tab, 'local');
          return { summary: `${Object.keys(data).length} localStorage key(s)`, data };
        }
        case 'local_set':
          await setWebStorage(tab, 'local', args.entries ?? {});
          return { summary: `Updated localStorage (${Object.keys(args.entries ?? {}).length} keys)` };
        case 'local_clear':
          await clearWebStorage(tab, 'local');
          return { summary: 'Cleared localStorage' };
        case 'session_get': {
          const data = await getWebStorage(tab, 'session');
          return { summary: `${Object.keys(data).length} sessionStorage key(s)`, data };
        }
        case 'session_set':
          await setWebStorage(tab, 'session', args.entries ?? {});
          return { summary: `Updated sessionStorage (${Object.keys(args.entries ?? {}).length} keys)` };
        case 'session_clear':
          await clearWebStorage(tab, 'session');
          return { summary: 'Cleared sessionStorage' };
        case 'checkpoint_save': {
          if (!args.name) throw new FlashError('INVALID_INPUT', 'checkpoint_save requires `name`');
          const cp = await saveCheckpoint(tab, runtime.checkpoints, args.name);
          return { summary: `Saved checkpoint "${cp.name}" (${cp.cookies.length} cookies)` };
        }
        case 'checkpoint_restore': {
          if (!args.name) throw new FlashError('INVALID_INPUT', 'checkpoint_restore requires `name`');
          const cp = await restoreCheckpoint(tab, runtime.checkpoints, args.name);
          return { summary: `Restored checkpoint "${cp.name}" (${cp.cookies.length} cookies)` };
        }
        case 'vault_save': {
          if (!args.name) throw new FlashError('INVALID_INPUT', 'vault_save requires `name`');
          const meta = await saveVaultEntry(tab, args.name);
          return { summary: `Encrypted vault saved "${meta.name}" (${meta.alg}, ${meta.cookieCount} cookies)`, data: meta };
        }
        case 'vault_load': {
          if (!args.name) throw new FlashError('INVALID_INPUT', 'vault_load requires `name`');
          const meta = await loadVaultEntry(tab, args.name, { forceOrigin: args.forceOrigin });
          return { summary: `Restored vault "${meta.name}" (${meta.cookieCount} cookies)`, data: meta };
        }
      }
    },
  );

  // 11. flash_config (standard+)
  register(
    'flash_config',
    'Inspect or hot-patch FLASH MCP configuration at runtime, switch performance presets (turbo/balanced/faithful), or inspect/reload plugins.',
    {
      action: z.enum(['get', 'set', 'preset', 'tool_preset', 'list_plugins', 'reload_plugins']).default('get'),
      patch: z.record(z.unknown()).optional(),
      preset: PerformanceProfileSchema.optional(),
      toolPreset: ToolPresetSchema.optional(),
    },
    async (args) => {
      switch (args.action) {
        case 'get':
          return { summary: `Active config (profile=${runtime.config.performance.profile}, tools=${runtime.config.tools.preset})`, data: runtime.config };
        case 'set': {
          if (!args.patch) throw new FlashError('INVALID_INPUT', 'set requires `patch`');
          // Prevent relaxing security.readOnly via tool call once enabled
          const secPatch = (args.patch as { security?: { readOnly?: boolean } }).security;
          if (runtime.config.security.readOnly && secPatch?.readOnly === false) {
            throw new FlashError('SECURITY_BLOCKED', 'Cannot disable security.readOnly at runtime via flash_config');
          }
          const updated = await runtime.updateConfig(args.patch as never);
          return { summary: `Updated FLASH MCP config`, data: updated };
        }
        case 'preset': {
          if (!args.preset) throw new FlashError('INVALID_INPUT', 'preset requires `preset`');
          const updated = await runtime.applyPreset(args.preset);
          return { summary: `Switched performance preset to "${args.preset}"`, data: updated.performance };
        }
        case 'tool_preset': {
          if (!args.toolPreset) throw new FlashError('INVALID_INPUT', 'tool_preset requires `toolPreset`');
          runtime.applyToolPreset(args.toolPreset);
          return { summary: `Updated tool preset to "${args.toolPreset}" (applies on next MCP session/restart)` };
        }
        case 'list_plugins': {
          const plugins = runtime.plugins.listPlugins();
          return { summary: `${plugins.length} plugin(s) loaded`, data: plugins };
        }
        case 'reload_plugins': {
          const count = await runtime.reloadPlugins();
          return { summary: `Reloaded ${count} plugin(s)` };
        }
      }
    },
  );

  // 11b. flash_export (standard+)
  register(
    'flash_export',
    'Export the active page as PDF (Page.printToPDF) or offline single-file MHTML archive (Page.captureSnapshot).',
    {
      format: z.enum(['pdf', 'mhtml']).default('pdf'),
      savePath: z.string().optional().describe('Optional file path to save output directly on disk'),
      landscape: z.boolean().optional(),
      printBackground: z.boolean().optional(),
      scale: z.number().min(0.1).max(2).optional(),
      tabId: z.string().optional(),
    },
    async (args) => {
      const tab = await runtime.resolveTab(args.tabId);
      if (args.format === 'pdf') {
        const res = await exportPdf(tab, {
          landscape: args.landscape,
          printBackground: args.printBackground,
          scale: args.scale,
          savePath: args.savePath,
        });
        return {
          summary: res.savedPath ? `Saved PDF to ${res.savedPath} (${res.bytes} bytes)` : `Generated PDF (${res.bytes} bytes)`,
          data: res.savedPath ? res : { bytes: res.bytes, base64Preview: res.base64?.slice(0, 64) },
        };
      }
      const res = await exportMhtml(tab, { savePath: args.savePath });
      return {
        summary: res.savedPath ? `Saved MHTML to ${res.savedPath} (${res.bytes} bytes)` : `Captured MHTML (${res.bytes} bytes)`,
        data: res.savedPath ? res : { bytes: res.bytes },
        ...(res.savedPath ? {} : { extraText: res.content }),
      };
    },
  );

  // 12. flash_eval (full)
  register(
    'flash_eval',
    'Evaluate JavaScript expression in the active page with async/await support.',
    {
      expression: z.string(),
      tabId: z.string().optional(),
      timeoutMs: z.number().int().min(100).max(120000).optional(),
    },
    async (args) => {
      runtime.guard.checkEval();
      const tab = await runtime.resolveTab(args.tabId);
      runtime.checkOriginActionAllowed(tab, 'eval');
      const res = await executeAction(
        tab,
        { action: 'eval', expression: args.expression, timeoutMs: args.timeoutMs },
        { defaultMode: 'fast', defaultTimeoutMs: args.timeoutMs ?? runtime.config.performance.actionTimeoutMs, stabilityMs: 0 },
      );
      return { summary: 'Evaluated JS', data: res.data };
    },
  );

  // 13. flash_assert (full)
  register(
    'flash_assert',
    'Run fast browser assertions (visible, hidden, text, value, url, count, attr, title, js).',
    {
      kind: z.enum(['visible', 'hidden', 'text', 'value', 'url', 'count', 'attr', 'title', 'js']),
      target: z.string().optional(),
      attr: z.string().optional(),
      expected: z.union([z.string(), z.number(), z.boolean()]).optional(),
      expression: z.string().optional(),
      tabId: z.string().optional(),
    },
    async (args) => {
      const tab = await runtime.resolveTab(args.tabId);
      const msg = await runAssertion(tab, {
        assertKind: args.kind,
        target: args.target,
        attr: args.attr,
        expected: args.expected,
        expression: args.expression,
      });
      return { summary: `PASS: ${msg}` };
    },
  );

  // 14. flash_visual_diff (full)
  register(
    'flash_visual_diff',
    'Capture a baseline screenshot or compare current page pixels against a saved baseline using in-browser Canvas2D diff.',
    {
      action: z.enum(['save_baseline', 'compare', 'list']),
      name: z.string().optional(),
      threshold: z.number().int().min(0).max(255).optional(),
      includeDiffImage: z.boolean().optional(),
      tabId: z.string().optional(),
    },
    async (args) => {
      const tab = await runtime.resolveTab(args.tabId);
      if (args.action === 'list') {
        const list = Array.from(tab.baselines.entries()).map(([k, v]) => ({ name: k, width: v.width, height: v.height, capturedAt: v.capturedAt }));
        return { summary: `${list.length} baseline(s)`, data: list };
      }
      if (!args.name) throw new FlashError('INVALID_INPUT', `${args.action} requires \`name\``);
      const shot = await runtime.takeScreenshot(tab, { format: 'png' });
      if (args.action === 'save_baseline') {
        tab.baselines.set(args.name, { pngBase64: shot.base64, width: shot.width, height: shot.height, capturedAt: Date.now() });
        return { summary: `Saved baseline "${args.name}" (${shot.width}x${shot.height})` };
      }
      const baseline = tab.baselines.get(args.name);
      if (!baseline) throw new FlashError('INVALID_INPUT', `Baseline "${args.name}" not found`);
      const diff = await compareScreenshotsInBrowser(tab, baseline.pngBase64, shot.base64, {
        threshold: args.threshold ?? 16,
        includeDiffImage: args.includeDiffImage ?? true,
      });
      return {
        summary: `Diff vs "${args.name}": ${diff.diffPercent}% changed (${diff.diffPixels} px)`,
        data: { ...diff, diffImageBase64: undefined },
        image: diff.diffImageBase64 ? { base64: diff.diffImageBase64, mimeType: 'image/png' } : undefined,
      };
    },
  );

  // 15. flash_browser (full)
  register(
    'flash_browser',
    'Inspect browser status, list/launch Chrome/Brave/Edge profiles with auto-attach CDP, attach to an endpoint, restart browser, or inspect downloads.',
    {
      action: z.enum(['status', 'attach', 'restart', 'downloads', 'list_profiles', 'launch_profile']).default('status'),
      cdpUrl: z.string().optional(),
      browser: z.enum(['Chrome', 'Brave', 'Edge']).optional(),
      profileQuery: z.string().optional().describe('Profile name, email, or dir (e.g. "Tariful", "Default", "Profile 1")'),
      url: z.string().optional().describe('Initial URL when launching a profile'),
      port: z.number().int().min(1).max(65535).optional(),
      tabId: z.string().optional(),
    },
    async (args) => {
      switch (args.action) {
        case 'status':
          return {
            summary: runtime.browser.isConnected ? 'Browser connected' : 'Browser idle (lazy-launch)',
            data: {
              connected: runtime.browser.isConnected,
              info: runtime.browser.getInfo(),
              telemetry: runtime.getTelemetrySummary(),
            },
          };
        case 'list_profiles': {
          const profiles = discoverBrowserProfiles({ browser: args.browser });
          return {
            summary: `Found ${profiles.length} browser profile(s)`,
            data: profiles,
          };
        }
        case 'launch_profile': {
          const launched = await launchBrowserProfile({
            browser: args.browser,
            profileQuery: args.profileQuery,
            url: args.url,
            port: args.port,
          });
          const info = await runtime.browser.attach(launched.wsEndpoint);
          return {
            summary: `${launched.reused ? 'Reused' : 'Launched'} ${launched.profile.browser} (${launched.profile.displayName}) on port ${launched.port}`,
            data: { ...launched, info },
          };
        }
        case 'attach': {
          if (!args.cdpUrl) throw new FlashError('INVALID_INPUT', 'attach requires `cdpUrl`');
          const info = await runtime.browser.attach(args.cdpUrl);
          return { summary: `Attached to ${info.wsEndpoint}`, data: info };
        }
        case 'restart': {
          const info = await runtime.browser.restart();
          return { summary: `Browser restarted (${info.browserName ?? info.mode})`, data: info };
        }
        case 'downloads': {
          const tab = await runtime.resolveTab(args.tabId);
          return { summary: `${tab.downloads.length} download(s)`, data: tab.downloads };
        }
      }
    },
  );

  // 16. flash_batch_tabs (full)
  register(
    'flash_batch_tabs',
    'Fan out navigation + extraction across multiple URLs concurrently using isolated tabs.',
    {
      urls: z.array(z.string()).min(1).max(12),
      extractKind: z.enum(['markdown', 'links', 'tables', 'meta', 'text']).default('markdown'),
      selector: z.string().optional(),
      closeAfter: z.boolean().default(true),
    },
    async (args) => {
      const results = await Promise.all(
        args.urls.map(async (rawUrl) => {
          let tab;
          const start = performance.now();
          try {
            const safeUrl = runtime.guard.checkNavigationUrl(rawUrl);
            tab = await runtime.tabs.createTab({ url: 'about:blank', makeActive: false });
            await runtime.navigate(tab, safeUrl);
            const data = await extractData(tab, { kind: args.extractKind, selector: args.selector });
            return {
              url: tab.url,
              title: tab.title,
              ok: true,
              durationMs: Math.round(performance.now() - start),
              data,
            };
          } catch (err) {
            return {
              url: rawUrl,
              ok: false,
              durationMs: Math.round(performance.now() - start),
              error: (err as Error).message,
            };
          } finally {
            if (tab && args.closeAfter) {
              await runtime.tabs.closeTab(tab.id).catch(() => undefined);
            }
          }
        }),
      );
      const okCount = results.filter((r) => r.ok).length;
      return {
        summary: `Batch tabs complete: ${okCount}/${results.length} succeeded`,
        data: results,
      };
    },
  );

  // 16b. flash_fbm (connects FLASH MCP directly to live fast-browser-mcp Chrome extension bridge)
  const fbm = new FbmClient();
  register(
    'flash_fbm',
    'Control your live, logged-in Google Chrome tabs directly through the connected fast-browser-mcp v2 extension bridge (127.0.0.1:19222).',
    {
      action: z.enum(['status', 'tabs', 'snapshot', 'act', 'extract', 'network']).default('status'),
      tabOp: z.enum(['list', 'open', 'switch', 'close', 'reload', 'back', 'forward']).optional(),
      tabId: z.number().int().optional(),
      url: z.string().optional(),
      steps: z.array(z.record(z.unknown())).optional().describe('Action steps for fast-browser-mcp act (click_text, fill_label, click, fill, wait_for_human, etc.)'),
      mode: z.enum(['text', 'links', 'tables']).optional(),
      selector: z.string().optional(),
      diff: z.boolean().optional(),
      viewportOnly: z.boolean().optional(),
      screenshot: z.boolean().optional(),
      networkOp: z.enum(['enable', 'list', 'body']).optional(),
      requestId: z.string().optional(),
      maxChars: z.number().int().min(200).max(100000).optional(),
      timeoutMs: z.number().int().min(500).max(180000).optional(),
    },
    async (args) => {
      if (args.action === 'status') {
        const status = await fbm.getStatus();
        return {
          summary: status.extensionConnected
            ? `fast-browser-mcp connected on port ${status.port} (${status.connectedClients ?? 1} client)`
            : `fast-browser-mcp reachable on port ${status.port} (extension NOT connected)`,
          data: status,
        };
      }
      if (args.action === 'tabs') {
        const op = args.tabOp ?? 'list';
        const res = await fbm.call('tabs_manage', { op, tabId: args.tabId, url: args.url }, args.timeoutMs ?? 15000);
        return { summary: `fbm tabs:${op} OK`, data: res };
      }
      if (args.action === 'snapshot') {
        const res = await fbm.call<{ formatted?: string; screenshotBase64?: string }>(
          'snapshot',
          {
            tabId: args.tabId,
            diff: args.diff,
            viewportOnly: args.viewportOnly,
            screenshot: args.screenshot,
          },
          args.timeoutMs ?? 20000,
        );
        return {
          summary: 'fbm live Chrome snapshot captured',
          extraText: res.formatted,
          image: res.screenshotBase64 ? { base64: res.screenshotBase64, mimeType: 'image/jpeg' } : undefined,
          data: res.formatted ? undefined : res,
        };
      }
      if (args.action === 'act') {
        if (!args.steps?.length) throw new FlashError('INVALID_INPUT', 'flash_fbm act requires non-empty `steps`');
        const res = await fbm.call<{ stepsCompleted?: number; snapshot?: { formatted?: string; screenshotBase64?: string } }>(
          'act',
          {
            tabId: args.tabId,
            steps: args.steps,
            diff: args.diff,
            viewportOnly: args.viewportOnly,
            screenshot: args.screenshot,
          },
          args.timeoutMs ?? 45000,
        );
        return {
          summary: `fbm act completed (${res.stepsCompleted ?? args.steps.length} step(s))`,
          extraText: res.snapshot?.formatted,
          image: res.snapshot?.screenshotBase64
            ? { base64: res.snapshot.screenshotBase64, mimeType: 'image/jpeg' }
            : undefined,
          data: res,
        };
      }
      if (args.action === 'extract') {
        const res = await fbm.call(
          'extract',
          { tabId: args.tabId, mode: args.mode ?? 'text', selector: args.selector, maxChars: args.maxChars },
          args.timeoutMs ?? 20000,
        );
        return { summary: `fbm extract:${args.mode ?? 'text'} OK`, data: res };
      }
      const res = await fbm.call(
        'network',
        { tabId: args.tabId, op: args.networkOp ?? 'list', requestId: args.requestId },
        args.timeoutMs ?? 20000,
      );
      return { summary: `fbm network:${args.networkOp ?? 'list'} OK`, data: res };
    },
  );

  // 16c. flash_mouse (real Windows hardware mouse pointer control — gated by security.allowDesktopControl)
  register(
    'flash_mouse',
    'Move, click, double-click, right-click, drag, or scroll the REAL OS hardware mouse pointer (Windows user32.dll) with smooth eased motion. Requires security.allowDesktopControl=true.',
    {
      action: z.enum(['position', 'screen_size', 'move', 'click', 'dblclick', 'right_click', 'drag', 'scroll']).default('position'),
      x: z.number().optional(),
      y: z.number().optional(),
      toX: z.number().optional(),
      toY: z.number().optional(),
      delta: z.number().optional().describe('Scroll amount (negative = down, positive = up; e.g. -360)'),
      durationMs: z.number().int().min(0).max(2000).optional(),
    },
    async (args) => {
      if (!runtime.config.security.allowDesktopControl) {
        throw new FlashError(
          'SECURITY_BLOCKED',
          'Real OS mouse control is disabled by security.allowDesktopControl=false.',
          { hint: 'Enable security.allowDesktopControl=true in flash-mcp.config.json or Customization Studio.' },
        );
      }
      if (args.action !== 'position' && args.action !== 'screen_size') {
        runtime.guard.checkReadOnly(`mouse:${args.action}`, true);
      }
      const res = await executeOsMouse(args);
      return {
        summary: `OS mouse ${args.action} OK`,
        data: res,
      };
    },
  );

  // 16d. flash_keyboard (real Windows OS keyboard typing & hotkeys — gated by security.allowDesktopControl)
  register(
    'flash_keyboard',
    'Type real Unicode text character-by-character, clear & type, press keys (Enter, Tab, Backspace, Escape, arrows, F1-F12), or trigger hotkeys (Ctrl+L, Ctrl+T, Ctrl+A, Ctrl+C, Ctrl+V, Alt+Tab) via native Windows SendInput. Requires security.allowDesktopControl=true.',
    {
      action: z.enum(['type', 'press', 'hotkey', 'clear_and_type']).default('type'),
      text: z.string().optional().describe('Unicode text to type (supports English, Bangla, symbols, newlines)'),
      key: z.string().optional().describe('Key name or chord, e.g. Enter, Tab, Backspace, Ctrl+L, Ctrl+Shift+T'),
      delayMs: z.number().int().min(0).max(300).optional().describe('Delay between characters in ms (0=instant, default 20)'),
      repeat: z.number().int().min(1).max(100).optional().describe('Number of times to tap key/hotkey'),
      submit: z.boolean().optional().describe('Press Enter right after typing'),
    },
    async (args) => {
      if (!runtime.config.security.allowDesktopControl) {
        throw new FlashError(
          'SECURITY_BLOCKED',
          'Real OS keyboard control is disabled by security.allowDesktopControl=false.',
          { hint: 'Enable security.allowDesktopControl=true in flash-mcp.config.json or Dashboard Settings.' },
        );
      }
      runtime.guard.checkReadOnly(`keyboard:${args.action}`, true);
      const res = await executeOsKeyboard(args);
      return {
        summary:
          args.action === 'type' || args.action === 'clear_and_type'
            ? `OS keyboard typed ${(args.text ?? '').length} char(s)${args.submit ? ' + Enter' : ''}`
            : `OS keyboard pressed ${args.key ?? args.text}`,
        data: res,
      };
    },
  );

  // 16e. flash_window (native Windows window manager — gated by security.allowDesktopControl)
  register(
    'flash_window',
    'List, inspect foreground, focus (strict foreground verification), maximize, minimize, restore, move/resize, snap (left/right/quadrant/center), move_to_monitor, pin topmost, or close Windows desktop windows. Requires security.allowDesktopControl=true.',
    {
      action: z
        .enum(['list', 'foreground', 'focus', 'maximize', 'minimize', 'restore', 'move_resize', 'snap', 'move_to_monitor', 'topmost', 'close'])
        .default('list'),
      hwnd: z.string().optional(),
      pid: z.number().int().optional(),
      processName: z.string().optional(),
      title: z.string().optional(),
      x: z.number().int().optional(),
      y: z.number().int().optional(),
      width: z.number().int().optional(),
      height: z.number().int().optional(),
      snap: z.enum(['left', 'right', 'top', 'bottom', 'top_left', 'top_right', 'bottom_left', 'bottom_right', 'center']).optional(),
      monitorIndex: z.number().int().min(0).max(16).optional(),
      topmost: z.boolean().optional(),
    },
    async (args) => {
      if (!runtime.config.security.allowDesktopControl) {
        throw new FlashError('SECURITY_BLOCKED', 'Desktop window control disabled by security.allowDesktopControl=false.');
      }
      checkDesktopAppPolicy(args.processName ?? args.title, runtime.config.security);
      if (args.action !== 'list' && args.action !== 'foreground') {
        runtime.guard.checkReadOnly(`window:${args.action}`, true);
      }
      const res = await executeOsWindow(args);
      return { summary: `Window ${args.action} OK`, data: res };
    },
  );

  // 16f. flash_screen (multi-monitor DPI-aware capture — gated by security.allowDesktopControl)
  register(
    'flash_screen',
    'List monitors or capture DPI-aware screenshots of the full screen, a specific monitor, a window, or a cropped pixel region (returns exact origin/scale metadata for 1:1 flash_mouse targeting). Requires security.allowDesktopControl=true.',
    {
      action: z.enum(['monitors', 'capture']).default('capture'),
      monitorIndex: z.number().int().min(-1).max(16).optional().describe('0-based monitor index, omit for primary, -1 for full virtual screen'),
      hwnd: z.string().optional(),
      windowTitle: z.string().optional(),
      processName: z.string().optional(),
      x: z.number().int().optional(),
      y: z.number().int().optional(),
      width: z.number().int().optional(),
      height: z.number().int().optional(),
      format: z.enum(['jpeg', 'png']).optional(),
      quality: z.number().int().min(20).max(98).optional(),
      maxWidth: z.number().int().min(200).max(7680).optional(),
    },
    async (args) => {
      if (!runtime.config.security.allowDesktopControl) {
        throw new FlashError('SECURITY_BLOCKED', 'Screen capture disabled by security.allowDesktopControl=false.');
      }
      const res = await executeOsScreen(args);
      if (args.action === 'monitors') {
        return { summary: 'Monitors listed', data: res };
      }
      const base64 = String(res.base64 ?? '');
      const mimeType = String(res.mimeType ?? 'image/jpeg');
      return {
        summary: `Captured ${res.width}x${res.height} from (${res.originX},${res.originY})`,
        data: { ...res, base64: undefined },
        image: base64 ? { base64, mimeType } : undefined,
      };
    },
  );

  // 16g. flash_ui (Windows UI Automation — zero pixel guessing! gated by security.allowDesktopControl)
  register(
    'flash_ui',
    'Inspect Windows app accessibility trees (@uN refs), find buttons/inputs by name/controlType, invoke/click them, or set text values natively via Windows UI Automation. Requires security.allowDesktopControl=true.',
    {
      action: z.enum(['tree', 'find', 'invoke', 'set_value']).default('tree'),
      hwnd: z.string().optional(),
      processName: z.string().optional(),
      windowTitle: z.string().optional(),
      ref: z.string().optional().describe('@uN ref from previous tree/find'),
      name: z.string().optional(),
      controlType: z.string().optional(),
      value: z.string().optional(),
      maxDepth: z.number().int().min(1).max(10).optional(),
      maxNodes: z.number().int().min(10).max(400).optional(),
    },
    async (args) => {
      if (!runtime.config.security.allowDesktopControl) {
        throw new FlashError('SECURITY_BLOCKED', 'Windows UI Automation disabled by security.allowDesktopControl=false.');
      }
      if (args.action === 'invoke' || args.action === 'set_value') {
        runtime.guard.checkReadOnly(`ui:${args.action}`, true);
      }
      const res = await executeOsUi(args);
      return {
        summary: `UI ${args.action} OK`,
        extraText: res.formatted,
        data: res.formatted ? undefined : res.data,
      };
    },
  );

  // 16h. flash_ocr (offline Windows 10/11 WinRT OCR returning text + exact screen bboxes)
  register(
    'flash_ocr',
    'Run fast offline Windows OCR (Windows.Media.Ocr) on any monitor, window, cropped region, or base64 image — returning text lines plus clickable DPI-aware bounding boxes. Requires security.allowDesktopControl=true.',
    {
      monitorIndex: z.number().int().min(-1).max(16).optional(),
      hwnd: z.string().optional(),
      windowTitle: z.string().optional(),
      processName: z.string().optional(),
      x: z.number().int().optional(),
      y: z.number().int().optional(),
      width: z.number().int().optional(),
      height: z.number().int().optional(),
      imageBase64: z.string().optional(),
      findText: z.string().optional().describe('Optional text query returning matching clickable center coordinates (cx, cy)'),
    },
    async (args) => {
      if (!runtime.config.security.allowDesktopControl) {
        throw new FlashError('SECURITY_BLOCKED', 'OCR disabled by security.allowDesktopControl=false.');
      }
      checkDesktopAppPolicy(args.processName ?? args.windowTitle, runtime.config.security);
      const res = await executeOsOcr(args);
      return {
        summary: `OCR read ${res.lineCount} line(s)${args.findText ? ` (${(res.matches ?? []).length} match(es))` : ''}`,
        data: res,
      };
    },
  );

  // 16i. flash_clipboard (Windows clipboard read/write/clear)
  register(
    'flash_clipboard',
    'Read or write text/HTML or check image state on the Windows clipboard (fast alternative to typing long blocks). Requires security.allowDesktopControl=true.',
    {
      action: z.enum(['get_text', 'set_text', 'get_html', 'has_image', 'clear']).default('get_text'),
      text: z.string().optional(),
    },
    async (args) => {
      if (!runtime.config.security.allowDesktopControl) {
        throw new FlashError('SECURITY_BLOCKED', 'Clipboard control disabled by security.allowDesktopControl=false.');
      }
      if (args.action === 'set_text' || args.action === 'clear') {
        runtime.guard.checkReadOnly(`clipboard:${args.action}`, true);
      }
      const res = await executeOsClipboard(args);
      return { summary: `Clipboard ${args.action} OK`, data: res };
    },
  );

  // 16j. flash_app (discover & launch installed Win32 + UWP Store apps)
  register(
    'flash_app',
    'List or launch installed Windows Start Menu and UWP Store apps (e.g. WhatsApp, Calculator, VS Code) without manual AppID lookup. Requires security.allowDesktopControl=true.',
    {
      action: z.enum(['list', 'launch']).default('list'),
      query: z.string().optional(),
      name: z.string().optional(),
      appId: z.string().optional(),
    },
    async (args) => {
      if (!runtime.config.security.allowDesktopControl) {
        throw new FlashError('SECURITY_BLOCKED', 'Desktop app launch disabled by security.allowDesktopControl=false.');
      }
      if (args.action === 'launch') {
        checkDesktopAppPolicy(args.name ?? args.appId, runtime.config.security);
        runtime.guard.checkReadOnly('app:launch', true);
      }
      const res = await executeOsApp(args);
      return { summary: `App ${args.action} OK`, data: res };
    },
  );

  // 16k. flash_notify (native Windows notification + optional TTS speech + emergency modifier release)
  register(
    'flash_notify',
    'Show a native Windows toast/balloon notification (optionally spoken via Windows Speech Synthesis), or release stuck OS modifier keys (Ctrl/Alt/Shift/Win). Requires security.allowDesktopControl=true.',
    {
      action: z.enum(['notify', 'release_keys']).default('notify'),
      title: z.string().optional(),
      message: z.string().optional(),
      durationMs: z.number().int().min(1000).max(15000).optional(),
      speak: z.boolean().optional().describe('Read message aloud with Windows Speech Synthesis'),
    },
    async (args) => {
      if (!runtime.config.security.allowDesktopControl) {
        throw new FlashError('SECURITY_BLOCKED', 'Notifications disabled by security.allowDesktopControl=false.');
      }
      if (args.action === 'release_keys') {
        const res = await releaseAllModifierKeys();
        return { summary: 'Released all OS modifier keys', data: res };
      }
      const res = await executeOsNotify({
        title: args.title,
        message: args.message ?? 'Task complete',
        durationMs: args.durationMs,
        speak: args.speak,
      });
      return { summary: `Notification sent${args.speak ? ' (+ spoken)' : ''}`, data: res };
    },
  );

  // 16l. flash_watch (background URL/text/window watcher with optional toast notification)
  register(
    'flash_watch',
    'Create, list, manually check, or remove background monitors for HTTP status, page text, or desktop window titles (optional Windows toast alert on match).',
    {
      action: z.enum(['create', 'list', 'check', 'remove', 'clear']).default('list'),
      id: z.string().optional(),
      name: z.string().optional(),
      kind: z.enum(['http_status', 'http_text', 'window_title']).optional(),
      target: z.string().optional().describe('URL (for http_*) or title substring (for window_title)'),
      expected: z.string().optional().describe('Expected status code or text match'),
      intervalSec: z.number().int().min(5).max(3600).optional(),
      notify: z.boolean().optional(),
    },
    async (args) => {
      switch (args.action) {
        case 'list':
          return { summary: `${runtime.watches.list().length} active watch(es)`, data: runtime.watches.list() };
        case 'create': {
          if (!args.kind || !args.target) throw new FlashError('INVALID_INPUT', 'create requires `kind` and `target`');
          const w = runtime.watches.create({
            name: args.name ?? args.target.slice(0, 40),
            kind: args.kind,
            target: args.target,
            expected: args.expected,
            intervalSec: args.intervalSec ?? 30,
            notify: args.notify !== false,
          });
          return { summary: `Created watch ${w.id} (${w.kind} every ${w.intervalSec}s)`, data: w };
        }
        case 'check': {
          if (!args.id) throw new FlashError('INVALID_INPUT', 'check requires `id`');
          const w = await runtime.watches.check(args.id);
          if (!w) throw new FlashError('INVALID_INPUT', `Watch "${args.id}" not found`);
          return { summary: `Watch ${w.id}: ${w.lastValue} (triggered=${w.triggered})`, data: w };
        }
        case 'remove': {
          if (!args.id) throw new FlashError('INVALID_INPUT', 'remove requires `id`');
          const ok = runtime.watches.remove(args.id);
          return { summary: ok ? `Removed watch ${args.id}` : `Watch "${args.id}" not found` };
        }
        case 'clear':
          runtime.watches.clearAll();
          return { summary: 'Cleared all watches' };
      }
    },
  );

  // Register plugin-contributed custom tools
  for (const pTool of runtime.plugins.getTools()) {
    register(pTool.name, pTool.description, pTool.inputSchema, async (args) => {
      const out = await pTool.handler(args, {
        getConfig: () => runtime.config,
        ensureTab: () => runtime.tabs.ensureActiveTab(),
        logger: runtime.logger.child(`tool:${pTool.name}`),
      });
      if (typeof out === 'string') return { summary: `Plugin tool ${pTool.name} OK`, extraText: out };
      return { summary: `Plugin tool ${pTool.name} OK`, data: out };
    });
  }

  return registered;
}
