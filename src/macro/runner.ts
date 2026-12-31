import { executeAction } from '../actions/interact.js';
import { executeOsApp } from '../actions/os-app.js';
import { executeOsClipboard } from '../actions/os-clipboard.js';
import { executeOsKeyboard } from '../actions/os-keyboard.js';
import { executeOsMouse } from '../actions/os-mouse.js';
import { executeOsNotify } from '../actions/os-notify.js';
import { executeOsWindow } from '../actions/os-window.js';
import { callFunctionOn, resolveElement } from '../actions/resolver.js';
import type { FlashConfig } from '../config/schema.js';
import type { FlashTab } from '../engine/tab.js';
import { extractData } from '../extract/extractor.js';
import type { SecurityGuard } from '../security/guard.js';
import { captureSnapshot } from '../snapshot/builder.js';
import { FlashError, asFlashError } from '../utils/errors.js';
import type { ConditionSpec, MacroStep } from './schema.js';

export interface MacroRunContext {
  tab: FlashTab;
  config: FlashConfig;
  guard: SecurityGuard;
  navigate: (tab: FlashTab, url: string, waitUntil?: 'commit' | 'domcontentloaded' | 'load' | 'networkidle') => Promise<void>;
}

export interface StepTrace {
  index: string;
  op: MacroStep['op'];
  ok: boolean;
  message: string;
  durationMs: number;
  savedAs?: string;
  skipped?: boolean;
}

export interface MacroRunResult {
  ok: boolean;
  totalSteps: number;
  executedSteps: number;
  failedSteps: number;
  durationMs: number;
  vars: Record<string, unknown>;
  trace: StepTrace[];
  lastError?: string;
  dryRun?: boolean;
}

export function interpolateTemplate(input: string, vars: Record<string, unknown>): string {
  return input.replace(/\{\{\s*([a-zA-Z0-9_.-]+)\s*\}\}/g, (_match, pathKey: string) => {
    const val = lookupVar(vars, pathKey);
    if (val === undefined || val === null) return '';
    return typeof val === 'object' ? JSON.stringify(val) : String(val);
  });
}

function lookupVar(vars: Record<string, unknown>, pathKey: string): unknown {
  const parts = pathKey.split('.');
  let cur: unknown = vars;
  for (const p of parts) {
    if (cur === null || cur === undefined || typeof cur !== 'object') return undefined;
    cur = (cur as Record<string, unknown>)[p];
  }
  return cur;
}

export async function runAssertion(
  tab: FlashTab,
  step: {
    assertKind?: MacroStep['assertKind'];
    target?: string;
    expected?: string | number | boolean;
    attr?: string;
    expression?: string;
  },
): Promise<string> {
  const kind = step.assertKind ?? (step.expression ? 'js' : step.target ? 'visible' : 'text');
  switch (kind) {
    case 'visible': {
      if (!step.target) throw new FlashError('INVALID_INPUT', 'assert visible requires `target`');
      const el = await resolveElement(tab, step.target, { scrollIntoView: false });
      if (el.box.width <= 0 || el.box.height <= 0) {
        throw new FlashError('ASSERTION_FAILED', `Expected "${step.target}" to be visible`);
      }
      return `"${step.target}" is visible`;
    }
    case 'hidden': {
      if (!step.target) throw new FlashError('INVALID_INPUT', 'assert hidden requires `target`');
      try {
        const el = await resolveElement(tab, step.target, { scrollIntoView: false });
        if (el.box.width > 0 && el.box.height > 0) {
          throw new FlashError('ASSERTION_FAILED', `Expected "${step.target}" to be hidden`);
        }
      } catch (err) {
        if (err instanceof FlashError && err.code === 'ASSERTION_FAILED') throw err;
      }
      return `"${step.target}" is hidden`;
    }
    case 'text': {
      const expected = String(step.expected ?? '');
      const text = await evalString(
        tab,
        step.target
          ? null
          : `(document.body ? document.body.innerText : '')`,
        step.target,
      );
      if (!text.includes(expected)) {
        throw new FlashError('ASSERTION_FAILED', `Expected text containing "${expected}", got "${text.slice(0, 120)}"`);
      }
      return `text contains "${expected}"`;
    }
    case 'value': {
      if (!step.target) throw new FlashError('INVALID_INPUT', 'assert value requires `target`');
      const el = await resolveElement(tab, step.target, { scrollIntoView: false });
      const actual = await callFunctionOn<string>(tab, el.objectId, 'function() { return String(this.value ?? ""); }');
      const expected = String(step.expected ?? '');
      if (actual !== expected) {
        throw new FlashError('ASSERTION_FAILED', `Expected value "${expected}", got "${actual}"`);
      }
      return `value equals "${expected}"`;
    }
    case 'attr': {
      if (!step.target || !step.attr) throw new FlashError('INVALID_INPUT', 'assert attr requires `target` and `attr`');
      const el = await resolveElement(tab, step.target, { scrollIntoView: false });
      const actual = await callFunctionOn<string | null>(
        tab,
        el.objectId,
        'function(a) { return this.getAttribute(a); }',
        [step.attr],
      );
      if (String(actual ?? '') !== String(step.expected ?? '')) {
        throw new FlashError('ASSERTION_FAILED', `Expected attr ${step.attr}="${step.expected}", got "${actual}"`);
      }
      return `attr ${step.attr} equals "${step.expected}"`;
    }
    case 'url': {
      const res = await tab.session.send<{ result?: { value?: string } }>('Runtime.evaluate', {
        expression: 'location.href',
        returnByValue: true,
      });
      const actual = res.result?.value ?? tab.url;
      const expected = String(step.expected ?? '');
      if (!actual.includes(expected)) {
        throw new FlashError('ASSERTION_FAILED', `Expected URL containing "${expected}", got "${actual}"`);
      }
      return `url contains "${expected}"`;
    }
    case 'title': {
      const actual = await tab.refreshTitle();
      const expected = String(step.expected ?? '');
      if (!actual.includes(expected)) {
        throw new FlashError('ASSERTION_FAILED', `Expected title containing "${expected}", got "${actual}"`);
      }
      return `title contains "${expected}"`;
    }
    case 'count': {
      if (!step.target) throw new FlashError('INVALID_INPUT', 'assert count requires `target` CSS selector');
      const res = await tab.session.send<{ result?: { value?: number } }>('Runtime.evaluate', {
        expression: `document.querySelectorAll(${JSON.stringify(step.target)}).length`,
        returnByValue: true,
      });
      const count = res.result?.value ?? 0;
      const expected = Number(step.expected ?? 0);
      if (count !== expected) {
        throw new FlashError('ASSERTION_FAILED', `Expected ${expected} elements for "${step.target}", got ${count}`);
      }
      return `count(${step.target}) == ${expected}`;
    }
    case 'js': {
      const expr = step.expression ?? String(step.expected ?? 'true');
      const res = await tab.session.send<{ result?: { value?: unknown } }>('Runtime.evaluate', {
        expression: `Boolean(${expr})`,
        returnByValue: true,
        awaitPromise: true,
      });
      if (!res.result?.value) {
        throw new FlashError('ASSERTION_FAILED', `JS assertion failed: ${expr}`);
      }
      return `js assertion passed`;
    }
  }
}

async function evalString(tab: FlashTab, expr: string | null, target?: string): Promise<string> {
  if (target) {
    const el = await resolveElement(tab, target, { scrollIntoView: false });
    return (await callFunctionOn<string>(tab, el.objectId, 'function() { return String(this.innerText ?? this.textContent ?? ""); }')) ?? '';
  }
  const res = await tab.session.send<{ result?: { value?: string } }>('Runtime.evaluate', {
    expression: expr ?? '""',
    returnByValue: true,
  });
  return String(res.result?.value ?? '');
}

async function evaluateCondition(tab: FlashTab, cond: ConditionSpec, vars: Record<string, unknown>): Promise<boolean> {
  let ok = true;
  if (cond.selector) {
    try {
      const el = await resolveElement(tab, interpolateTemplate(cond.selector, vars), { scrollIntoView: false });
      ok = ok && el.box.width > 0 && el.box.height > 0;
    } catch {
      ok = false;
    }
  }
  if (ok && cond.text !== undefined) {
    const wanted = interpolateTemplate(cond.text, vars).toLowerCase();
    const res = await tab.session.send<{ result?: { value?: boolean } }>('Runtime.evaluate', {
      expression: `(document.body?.innerText || '').toLowerCase().includes(${JSON.stringify(wanted)})`,
      returnByValue: true,
    });
    ok = ok && Boolean(res.result?.value);
  }
  if (ok && cond.urlContains !== undefined) {
    const res = await tab.session.send<{ result?: { value?: string } }>('Runtime.evaluate', {
      expression: 'location.href',
      returnByValue: true,
    });
    ok = ok && String(res.result?.value ?? tab.url).includes(interpolateTemplate(cond.urlContains, vars));
  }
  if (ok && cond.js !== undefined) {
    const res = await tab.session.send<{ result?: { value?: unknown } }>('Runtime.evaluate', {
      expression: `Boolean(${interpolateTemplate(cond.js, vars)})`,
      returnByValue: true,
      awaitPromise: true,
    });
    ok = ok && Boolean(res.result?.value);
  }
  if (ok && cond.varEquals) {
    ok = ok && lookupVar(vars, cond.varEquals.name) === cond.varEquals.value;
  }
  return cond.not ? !ok : ok;
}

export async function runMacro(
  ctx: MacroRunContext,
  steps: MacroStep[],
  options: { variables?: Record<string, unknown>; stopOnError?: boolean; dryRun?: boolean } = {},
): Promise<MacroRunResult> {
  const start = performance.now();
  const vars: Record<string, unknown> = { ...(options.variables ?? {}) };
  const trace: StepTrace[] = [];
  let executedSteps = 0;
  let failedSteps = 0;
  let lastError: string | undefined;
  let aborted = false;

  const stopOnErrorDefault = options.stopOnError !== false;

  const execList = async (list: MacroStep[], prefix: string): Promise<void> => {
    for (let i = 0; i < list.length; i++) {
      if (aborted) return;
      const step = list[i];
      const idx = prefix ? `${prefix}.${i + 1}` : `${i + 1}`;
      const stepStart = performance.now();

      if (options.dryRun) {
        trace.push({
          index: idx,
          op: step.op,
          ok: true,
          message: `[dry-run] would execute ${step.op}${step.target ? ` on ${step.target}` : ''}${step.url ? ` -> ${step.url}` : ''}`,
          durationMs: 0,
          skipped: true,
        });
        continue;
      }

      // Control-flow steps
      if (step.op === 'if') {
        const condOk = step.condition ? await evaluateCondition(ctx.tab, step.condition, vars) : false;
        trace.push({
          index: idx,
          op: 'if',
          ok: true,
          message: `condition=${condOk}`,
          durationMs: Math.round((performance.now() - stepStart) * 10) / 10,
        });
        executedSteps += 1;
        if (condOk && step.then) await execList(step.then, `${idx}T`);
        else if (!condOk && step.else) await execList(step.else, `${idx}F`);
        continue;
      }

      if (step.op === 'repeat') {
        const times = step.times ?? 1;
        executedSteps += 1;
        for (let r = 0; r < times && !aborted; r++) {
          vars.$index = r;
          await execList(step.steps ?? [], `${idx}[${r}]`);
        }
        trace.push({
          index: idx,
          op: 'repeat',
          ok: !aborted,
          message: `repeated ${times} time(s)`,
          durationMs: Math.round((performance.now() - stepStart) * 10) / 10,
        });
        continue;
      }

      if (step.op === 'for_each') {
        const rawItems = typeof step.items === 'string' ? lookupVar(vars, step.items) : step.items;
        const arr = Array.isArray(rawItems) ? rawItems : [];
        const varName = step.itemVar ?? 'item';
        executedSteps += 1;
        for (let r = 0; r < arr.length && !aborted; r++) {
          vars[varName] = arr[r];
          vars.$index = r;
          await execList(step.steps ?? [], `${idx}[${r}]`);
        }
        trace.push({
          index: idx,
          op: 'for_each',
          ok: !aborted,
          message: `iterated ${arr.length} item(s)`,
          durationMs: Math.round((performance.now() - stepStart) * 10) / 10,
        });
        continue;
      }

      const maxAttempts = 1 + (step.retries ?? 0);
      let attemptErr: FlashError | undefined;
      let stepMsg = '';
      let savedVal: unknown;
      let didSave = false;

      for (let attempt = 1; attempt <= maxAttempts; attempt++) {
        try {
          const out = await execSingleStep(ctx, step, vars);
          stepMsg = out.message;
          if (step.saveAs) {
            vars[step.saveAs] = out.value;
            savedVal = out.value;
            didSave = true;
          }
          attemptErr = undefined;
          break;
        } catch (err) {
          attemptErr = asFlashError(err, 'MACRO_ERROR');
          if (attempt < maxAttempts) {
            await new Promise((r) => setTimeout(r, 120 * attempt));
          }
        }
      }

      executedSteps += 1;
      const durationMs = Math.round((performance.now() - stepStart) * 10) / 10;

      if (attemptErr) {
        failedSteps += 1;
        lastError = `[step ${idx} ${step.op}] ${attemptErr.message}`;
        trace.push({
          index: idx,
          op: step.op,
          ok: false,
          message: attemptErr.message,
          durationMs,
        });
        const shouldStop = step.onError ? step.onError === 'stop' : stopOnErrorDefault;
        if (shouldStop) {
          aborted = true;
          return;
        }
      } else {
        void savedVal;
        trace.push({
          index: idx,
          op: step.op,
          ok: true,
          message: stepMsg,
          durationMs,
          ...(didSave ? { savedAs: step.saveAs } : {}),
        });
      }
    }
  };

  await execList(steps, '');

  return {
    ok: failedSteps === 0,
    totalSteps: steps.length,
    executedSteps,
    failedSteps,
    durationMs: Math.round((performance.now() - start) * 10) / 10,
    vars,
    trace,
    ...(lastError ? { lastError } : {}),
    ...(options.dryRun ? { dryRun: true } : {}),
  };
}

async function execSingleStep(
  ctx: MacroRunContext,
  step: MacroStep,
  vars: Record<string, unknown>,
): Promise<{ message: string; value?: unknown }> {
  const interp = (v?: string) => (v !== undefined ? interpolateTemplate(v, vars) : undefined);

  if (step.op === 'set_var') {
    const val = interp(step.value) ?? '';
    return { message: `set ${step.saveAs ?? 'var'}`, value: val };
  }

  if (step.op === 'navigate') {
    const rawUrl = interp(step.url ?? step.value) ?? '';
    const safeUrl = ctx.guard.checkNavigationUrl(rawUrl);
    await ctx.navigate(ctx.tab, safeUrl);
    return { message: `navigated to ${safeUrl}`, value: ctx.tab.url };
  }

  if (step.op === 'assert') {
    const msg = await runAssertion(ctx.tab, {
      assertKind: step.assertKind,
      target: interp(step.target),
      expected: typeof step.expected === 'string' ? interp(step.expected) : step.expected,
      attr: interp(step.attr),
      expression: interp(step.expression),
    });
    return { message: `assert ok: ${msg}`, value: true };
  }

  if (step.op === 'extract') {
    const data = await extractData(ctx.tab, {
      kind: step.extractKind ?? 'text',
      selector: interp(step.target),
      itemSelector: interp(step.itemSelector),
      fields: step.fields,
    });
    return { message: `extracted ${step.extractKind ?? 'text'}`, value: data };
  }

  if (step.op === 'snapshot') {
    const snap = await captureSnapshot(
      ctx.tab,
      { mode: step.snapshotMode, selector: interp(step.target) },
      {
        mode: ctx.config.snapshot.defaultMode,
        maxNodes: ctx.config.snapshot.maxNodes,
        maxChars: ctx.config.snapshot.maxChars,
        viewportOnly: ctx.config.snapshot.viewportOnly,
        includeIframes: ctx.config.snapshot.includeIframes,
        includeShadowDom: ctx.config.snapshot.includeShadowDom,
        includeCursorHints: ctx.config.snapshot.includeCursorHints,
        includeUrls: ctx.config.snapshot.includeUrls,
      },
    );
    ctx.tab.lastSnapshot = snap;
    return { message: `snapshot (${snap.nodes.length} nodes)`, value: snap.formatted };
  }

  if (step.op === 'if' || step.op === 'repeat' || step.op === 'for_each') {
    throw new FlashError('MACRO_ERROR', `Control-flow op "${step.op}" should be handled by runner loop`);
  }

  // Hybrid desktop OS macro steps (strictly gated by security.allowDesktopControl)
  if (
    step.op === 'os_window' ||
    step.op === 'os_mouse' ||
    step.op === 'os_keyboard' ||
    step.op === 'os_clipboard' ||
    step.op === 'os_app' ||
    step.op === 'os_notify'
  ) {
    if (!ctx.config.security.allowDesktopControl) {
      throw new FlashError('SECURITY_BLOCKED', `Macro step "${step.op}" requires security.allowDesktopControl=true`);
    }
    const val = interp(step.value);
    const tgt = interp(step.target);
    const key = interp(step.key);
    if (step.op === 'os_window') {
      const r = await executeOsWindow({ action: (val as 'focus' | 'maximize' | 'minimize' | 'restore' | 'close' | 'list') || 'focus', title: tgt, processName: tgt });
      return { message: `os_window ${val ?? 'focus'}`, value: r };
    }
    if (step.op === 'os_mouse') {
      const r = await executeOsMouse({ action: (val as 'move' | 'click' | 'dblclick' | 'right_click' | 'scroll') || 'click', x: step.deltaX, y: step.deltaY });
      return { message: `os_mouse ${val ?? 'click'}`, value: r };
    }
    if (step.op === 'os_keyboard') {
      const r = key
        ? await executeOsKeyboard({ action: 'hotkey', key })
        : await executeOsKeyboard({ action: 'type', text: val ?? '', submit: step.submit });
      return { message: `os_keyboard ${key ?? 'type'}`, value: r };
    }
    if (step.op === 'os_clipboard') {
      const r = await executeOsClipboard({ action: val !== undefined ? 'set_text' : 'get_text', text: val });
      return { message: `os_clipboard ${val !== undefined ? 'set' : 'get'}`, value: r.text ?? r };
    }
    if (step.op === 'os_app') {
      const r = await executeOsApp({ action: 'launch', name: tgt ?? val });
      return { message: `os_app launch ${tgt ?? val}`, value: r };
    }
    if (step.op === 'os_notify') {
      const r = await executeOsNotify({ title: tgt ?? 'FLASH Macro', message: val ?? 'Done' });
      return { message: `os_notify`, value: r };
    }
    throw new FlashError('MACRO_ERROR', `Unsupported OS macro op: ${step.op}`);
  }

  // Remaining ops delegate directly to unified action engine with security enforcement
  ctx.guard.checkAction(step.op);
  const files = step.op === 'upload' && step.files ? ctx.guard.validateUploadPaths(step.files.map((f) => interp(f)!)) : step.files;

  const res = await executeAction(
    ctx.tab,
    {
      action: step.op,
      target: interp(step.target),
      toTarget: interp(step.toTarget),
      value: interp(step.value),
      values: step.values?.map((v) => interp(v)!),
      key: interp(step.key),
      expression: interp(step.expression),
      direction: step.direction,
      deltaX: step.deltaX,
      deltaY: step.deltaY,
      files,
      accept: step.accept,
      promptText: interp(step.promptText),
      submit: step.submit,
      clearFirst: step.clearFirst,
      waitState: step.waitState,
      timeoutMs: step.timeoutMs,
    },
    {
      defaultMode: ctx.config.performance.interactionMode,
      defaultTimeoutMs: step.timeoutMs ?? ctx.config.performance.actionTimeoutMs,
      stabilityMs: ctx.config.performance.autoWaitStabilityMs,
    },
  );
  return { message: res.message, value: res.data };
}
