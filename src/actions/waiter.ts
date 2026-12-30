import type { FlashTab } from '../engine/tab.js';
import { FlashError } from '../utils/errors.js';
import { matchesUrlPattern } from '../utils/glob.js';
import { resolveElement } from './resolver.js';

export type WaitCondition =
  | { kind: 'selector'; target: string; state?: 'visible' | 'hidden' | 'attached' }
  | { kind: 'text'; text: string; gone?: boolean }
  | { kind: 'url'; pattern: string }
  | { kind: 'js'; expression: string }
  | { kind: 'idle'; ms?: number }
  | { kind: 'load'; state?: 'commit' | 'domcontentloaded' | 'load' | 'networkidle' }
  | { kind: 'timeout'; ms: number };

export async function waitForCondition(
  tab: FlashTab,
  condition: WaitCondition,
  timeoutMs = 10000,
): Promise<{ waitedMs: number; detail: string }> {
  const start = Date.now();
  const deadline = start + timeoutMs;

  if (condition.kind === 'timeout') {
    const ms = Math.min(condition.ms, timeoutMs);
    await delay(ms);
    return { waitedMs: Math.round(Date.now() - start), detail: `waited ${ms}ms` };
  }

  if (condition.kind === 'load') {
    const state = condition.state ?? 'domcontentloaded';
    if (state === 'commit') {
      return { waitedMs: 0, detail: 'commit' };
    }
    if (state === 'networkidle') {
      await waitForNetworkIdle(tab, 350, deadline);
      return { waitedMs: Math.round(Date.now() - start), detail: 'networkidle' };
    }
    const check = state === 'domcontentloaded'
      ? `document.readyState === 'interactive' || document.readyState === 'complete'`
      : `document.readyState === 'complete'`;
    await pollUntil(async () => {
      const res = await tab.session.send<{ result?: { value?: boolean } }>('Runtime.evaluate', {
        expression: check,
        returnByValue: true,
      }).catch(() => null);
      return Boolean(res?.result?.value);
    }, deadline, 25, `page readyState (${state})`);
    return { waitedMs: Math.round(Date.now() - start), detail: state };
  }

  if (condition.kind === 'idle') {
    await waitForNetworkIdle(tab, condition.ms ?? 300, deadline);
    return { waitedMs: Math.round(Date.now() - start), detail: 'network idle' };
  }

  if (condition.kind === 'url') {
    await pollUntil(async () => {
      const res = await tab.session.send<{ result?: { value?: string } }>('Runtime.evaluate', {
        expression: 'location.href',
        returnByValue: true,
      }).catch(() => null);
      const current = res?.result?.value ?? tab.url;
      tab.url = current;
      return current.includes(condition.pattern) || matchesUrlPattern(current, condition.pattern);
    }, deadline, 30, `URL matching "${condition.pattern}"`);
    return { waitedMs: Math.round(Date.now() - start), detail: `url matched ${condition.pattern}` };
  }

  if (condition.kind === 'text') {
    const targetLower = condition.text.toLowerCase();
    await pollUntil(async () => {
      const res = await tab.session.send<{ result?: { value?: boolean } }>('Runtime.evaluate', {
        expression: `(() => {
          const text = (document.body ? document.body.innerText : '').toLowerCase();
          return text.includes(${JSON.stringify(targetLower)});
        })()`,
        returnByValue: true,
      }).catch(() => null);
      const found = Boolean(res?.result?.value);
      return condition.gone ? !found : found;
    }, deadline, 35, `text ${condition.gone ? 'absent' : 'visible'}: "${condition.text}"`);
    return {
      waitedMs: Math.round(Date.now() - start),
      detail: `text ${condition.gone ? 'gone' : 'found'}: ${condition.text}`,
    };
  }

  if (condition.kind === 'js') {
    await pollUntil(async () => {
      const res = await tab.session.send<{ result?: { value?: unknown } }>('Runtime.evaluate', {
        expression: `Boolean(${condition.expression})`,
        returnByValue: true,
        awaitPromise: true,
      }).catch(() => null);
      return Boolean(res?.result?.value);
    }, deadline, 35, `JS predicate: ${condition.expression}`);
    return { waitedMs: Math.round(Date.now() - start), detail: 'js truthy' };
  }

  // selector
  const state = condition.state ?? 'visible';
  await pollUntil(async () => {
    try {
      const el = await resolveElement(tab, condition.target, { scrollIntoView: false });
      const visible = el.box.width > 0 && el.box.height > 0;
      if (state === 'attached') return true;
      if (state === 'visible') return visible;
      return !visible;
    } catch {
      return state === 'hidden';
    }
  }, deadline, 30, `selector "${condition.target}" to be ${state}`);
  return { waitedMs: Math.round(Date.now() - start), detail: `${condition.target} is ${state}` };
}

async function waitForNetworkIdle(tab: FlashTab, quietMs: number, deadline: number): Promise<void> {
  let lastSeen = Date.now();
  await pollUntil(async () => {
    const recent = tab.networkEntries.some(
      (n) => !n.endTime && Date.now() - n.startTime < 10_000,
    );
    if (recent) {
      lastSeen = Date.now();
      return false;
    }
    return Date.now() - lastSeen >= quietMs;
  }, deadline, 40, `network idle (${quietMs}ms)`);
}

async function pollUntil(
  check: () => Promise<boolean>,
  deadline: number,
  intervalMs: number,
  description: string,
): Promise<void> {
  let step = intervalMs;
  while (Date.now() < deadline) {
    if (await check()) return;
    await delay(Math.min(step, Math.max(5, deadline - Date.now())));
    step = Math.min(120, Math.round(step * 1.25));
  }
  throw new FlashError('WAIT_TIMEOUT', `Timed out waiting for ${description}`, {
    recoverable: true,
  });
}

export function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
