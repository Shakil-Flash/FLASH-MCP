import type { CdpSession } from '../engine/cdp-client.js';
import type { FlashTab } from '../engine/tab.js';
import type { ElementFingerprint } from '../snapshot/types.js';
import { FlashError } from '../utils/errors.js';

export interface ResolvedElement {
  objectId: string;
  session: CdpSession;
  backendDOMNodeId?: number;
  ref?: string;
  healed: boolean;
  tag: string;
  box: { x: number; y: number; width: number; height: number; cx: number; cy: number };
}

export function looksLikeRef(target: string): boolean {
  return /^@?e\d+$/i.test(target.trim()) || /^\[e\d+\]$/i.test(target.trim());
}

/**
 * Resolves a target string to a live CDP RemoteObject + geometry.
 * Supports:
 * - `@e12` / `e12` / `[e12]` refs with automatic semantic healing if node went stale
 * - `testid=foo`
 * - `text=Sign in` or `text="Sign in"`
 * - `role=button[name="Submit"]`
 * - `xpath=//button[@id='ok']`
 * - `css=...` or any CSS selector (`#id`, `.cls`, `input[name="email"]`, etc.)
 */
export async function resolveElement(
  tab: FlashTab,
  rawTarget: string,
  options: { scrollIntoView?: boolean } = {},
): Promise<ResolvedElement> {
  const target = rawTarget.trim();
  if (!target) {
    throw new FlashError('INVALID_INPUT', 'Target selector/ref cannot be empty');
  }

  let objectId: string | undefined;
  let backendDOMNodeId: number | undefined;
  let ref: string | undefined;
  let healed = false;
  let ownerSession: CdpSession = tab.session;

  if (looksLikeRef(target)) {
    const entry = tab.refs.get(target);
    if (!entry) {
      throw new FlashError('ELEMENT_NOT_FOUND', `Unknown element ref "${target}". Run flash_snapshot first.`, {
        recoverable: true,
        hint: 'Capture a fresh snapshot to obtain current @eN refs, or pass a CSS/text/role selector.',
      });
    }
    ref = entry.ref;
    ownerSession = tab.getSessionById(entry.sessionId);
    try {
      const resolved = await ownerSession.send<{ object: { objectId?: string } }>('DOM.resolveNode', {
        backendNodeId: entry.backendDOMNodeId,
      });
      objectId = resolved.object?.objectId;
      backendDOMNodeId = entry.backendDOMNodeId;
      // Detached DOM nodes can still resolve via backendNodeId until GC runs — verify isConnected!
      if (objectId) {
        const connected = await callFunctionOnSession<boolean>(
          ownerSession,
          objectId,
          'function() { return Boolean(this && this.isConnected); }',
        ).catch(() => false);
        if (!connected) {
          objectId = undefined;
        }
      }
    } catch {
      objectId = undefined;
    }

    // Auto-heal stale/detached ref via semantic fingerprint!
    if (!objectId) {
      const healedObj = await healRefByFingerprint(ownerSession, entry.fingerprint);
      if (healedObj) {
        objectId = healedObj.objectId;
        healed = true;
        try {
          const desc = await ownerSession.send<{ node: { backendNodeId: number } }>('DOM.describeNode', {
            objectId,
          });
          backendDOMNodeId = desc.node.backendNodeId;
          tab.refs.updateBackendId(entry.ref, backendDOMNodeId);
        } catch {
          // ignore
        }
      }
    }

    if (!objectId) {
      throw new FlashError('ELEMENT_STALE', `Element ref "${target}" is detached and could not be auto-healed`, {
        recoverable: true,
        details: { fingerprint: entry.fingerprint },
        hint: 'Capture a fresh flash_snapshot and retry.',
      });
    }
  } else {
    objectId = await resolveBySelectorExpr(tab, target);
    if (!objectId) {
      throw new FlashError('ELEMENT_NOT_FOUND', `Element not found for target: ${target}`, {
        recoverable: true,
      });
    }
    try {
      const desc = await ownerSession.send<{ node: { backendNodeId: number } }>('DOM.describeNode', { objectId });
      backendDOMNodeId = desc.node.backendNodeId;
    } catch {
      // ignore
    }
  }

  // Optionally scroll into view and read accurate bounding rect & tag in one call
  const meta = await callFunctionOnSession<{
    tag: string;
    x: number;
    y: number;
    width: number;
    height: number;
  }>(
    ownerSession,
    objectId,
    `function(shouldScroll) {
      const el = this.nodeType === 1 ? this : this.parentElement;
      if (!el) return null;
      if (shouldScroll && typeof el.scrollIntoView === 'function') {
        const r0 = el.getBoundingClientRect();
        const inView = r0.top >= 0 && r0.bottom <= window.innerHeight && r0.left >= 0 && r0.right <= window.innerWidth;
        if (!inView) el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
      }
      const r = el.getBoundingClientRect();
      return { tag: el.tagName.toLowerCase(), x: r.x, y: r.y, width: r.width, height: r.height };
    }`,
    [options.scrollIntoView !== false],
  );

  if (!meta) {
    throw new FlashError('ELEMENT_STALE', `Resolved target "${target}" is no longer attached to an element`, {
      recoverable: true,
    });
  }

  return {
    objectId,
    session: ownerSession,
    backendDOMNodeId,
    ref,
    healed,
    tag: meta.tag,
    box: {
      x: meta.x,
      y: meta.y,
      width: meta.width,
      height: meta.height,
      cx: Math.round(meta.x + meta.width / 2),
      cy: Math.round(meta.y + meta.height / 2),
    },
  };
}

async function resolveBySelectorExpr(tab: FlashTab, target: string): Promise<string | undefined> {
  const expr = buildSelectorLookupJs(target);
  const res = await tab.session.send<{
    result?: { objectId?: string; subtype?: string };
    exceptionDetails?: { text?: string };
  }>('Runtime.evaluate', {
    expression: expr,
    returnByValue: false,
  });
  if (res.exceptionDetails) {
    throw new FlashError('INVALID_INPUT', `Invalid selector "${target}": ${res.exceptionDetails.text ?? 'syntax error'}`);
  }
  if (!res.result?.objectId || res.result.subtype === 'null') return undefined;
  return res.result.objectId;
}

function buildSelectorLookupJs(target: string): string {
  if (target.startsWith('css=')) {
    return `document.querySelector(${JSON.stringify(target.slice(4))})`;
  }
  if (target.startsWith('testid=')) {
    const id = target.slice(7).replace(/^["']|["']$/g, '');
    return `document.querySelector(${JSON.stringify(`[data-testid="${id}"],[data-test="${id}"],[data-cy="${id}"]`)})`;
  }
  if (target.startsWith('xpath=')) {
    const xp = target.slice(6);
    return `document.evaluate(${JSON.stringify(xp)}, document, null, XPathResult.FIRST_ORDERED_NODE_TYPE, null).singleNodeValue`;
  }
  if (target.startsWith('text=')) {
    const wanted = target.slice(5).replace(/^["']|["']$/g, '');
    return `((q) => {
      const ql = q.toLowerCase();
      const els = Array.from(document.querySelectorAll('a,button,label,[role="button"],[role="link"],[role="tab"],[role="menuitem"],li,p,span,div,h1,h2,h3,h4,h5,h6'));
      let exact = null;
      let partial = null;
      for (const el of els) {
        const st = getComputedStyle(el);
        if (st.display === 'none' || st.visibility === 'hidden') continue;
        const txt = (el.innerText || el.textContent || '').replace(/\\s+/g, ' ').trim().toLowerCase();
        if (!txt) continue;
        if (txt === ql && !exact) { exact = el; break; }
        if (txt.includes(ql)) {
          if (!partial || txt.length < (partial.innerText || '').length) partial = el;
        }
      }
      return exact || partial;
    })(${JSON.stringify(wanted)})`;
  }
  if (target.startsWith('role=')) {
    const m = target.match(/^role=([a-z0-9_-]+)(?:\[name=["']?(.+?)["']?\])?$/i);
    if (m) {
      const role = m[1].toLowerCase();
      const name = m[2] ?? '';
      return `((role, name) => {
        const ROLE_MAP = {
          button: 'button,input[type="button"],input[type="submit"],input[type="reset"],[role="button"]',
          link: 'a[href],[role="link"]',
          textbox: 'input:not([type]),input[type="text"],input[type="email"],input[type="password"],input[type="search"],input[type="url"],input[type="tel"],textarea,[contenteditable="true"],[role="textbox"]',
          searchbox: 'input[type="search"],[role="searchbox"]',
          checkbox: 'input[type="checkbox"],[role="checkbox"]',
          radio: 'input[type="radio"],[role="radio"]',
          combobox: 'select,[role="combobox"]',
          heading: 'h1,h2,h3,h4,h5,h6,[role="heading"]',
          tab: '[role="tab"]',
          menuitem: '[role="menuitem"]',
        };
        const sel = ROLE_MAP[role] || ('[role="' + role + '"]');
        const nl = name.toLowerCase();
        for (const el of document.querySelectorAll(sel)) {
          const st = getComputedStyle(el);
          if (st.display === 'none' || st.visibility === 'hidden') continue;
          if (!nl) return el;
          const id = el.id;
          const label = (id && document.querySelector('label[for="' + CSS.escape(id) + '"]')?.innerText) ||
            el.getAttribute('aria-label') || el.getAttribute('placeholder') || el.innerText || el.value || '';
          const norm = label.replace(/\\s+/g, ' ').trim().toLowerCase();
          if (norm === nl || norm.includes(nl)) return el;
        }
        return null;
      })(${JSON.stringify(role)}, ${JSON.stringify(name)})`;
    }
  }
  // Default: CSS selector (deep query fallback supports simple open shadow roots if normal query misses)
  return `((sel) => {
    try {
      const direct = document.querySelector(sel);
      if (direct) return direct;
    } catch (e) { throw e; }
    const walk = (root) => {
      for (const el of root.querySelectorAll('*')) {
        if (el.shadowRoot) {
          const hit = el.shadowRoot.querySelector(sel);
          if (hit) return hit;
          const nested = walk(el.shadowRoot);
          if (nested) return nested;
        }
      }
      return null;
    };
    return walk(document);
  })(${JSON.stringify(target)})`;
}

async function healRefByFingerprint(
  session: CdpSession,
  fp: ElementFingerprint,
): Promise<{ objectId: string } | undefined> {
  const res = await session.send<{ result?: { objectId?: string; subtype?: string } }>('Runtime.evaluate', {
    expression: `((fp) => {
      if (fp.id) {
        const byId = document.getElementById(fp.id);
        if (byId) return byId;
      }
      if (fp.testId) {
        const byTest = document.querySelector('[data-testid="' + CSS.escape(fp.testId) + '"],[data-test="' + CSS.escape(fp.testId) + '"]');
        if (byTest) return byTest;
      }
      const candidates = Array.from(document.querySelectorAll(fp.tag || '*')).filter((el) => {
        const st = getComputedStyle(el);
        return st.display !== 'none' && st.visibility !== 'hidden';
      });
      const nl = (fp.name || '').toLowerCase();
      const matched = candidates.filter((el) => {
        if (fp.placeholder && el.getAttribute('placeholder') === fp.placeholder) return true;
        if (fp.href && el.getAttribute('href') === fp.href) return true;
        if (!nl) return false;
        const id = el.id;
        const label = (id && document.querySelector('label[for="' + CSS.escape(id) + '"]')?.innerText) ||
          el.getAttribute('aria-label') || el.innerText || el.value || el.getAttribute('placeholder') || '';
        const norm = label.replace(/\\s+/g, ' ').trim().toLowerCase();
        return norm === nl;
      });
      if (matched.length > 0) {
        return matched[Math.min(fp.nthOfRole || 0, matched.length - 1)];
      }
      return null;
    })(${JSON.stringify(fp)})`,
    returnByValue: false,
  });
  if (res.result?.objectId && res.result.subtype !== 'null') {
    return { objectId: res.result.objectId };
  }
  return undefined;
}

export async function callFunctionOnSession<T>(
  session: CdpSession,
  objectId: string,
  functionDeclaration: string,
  args: unknown[] = [],
): Promise<T> {
  const res = await session.send<{
    result?: { value?: T };
    exceptionDetails?: { text?: string; exception?: { description?: string } };
  }>('Runtime.callFunctionOn', {
    objectId,
    functionDeclaration,
    arguments: args.map((v) => ({ value: v })),
    returnByValue: true,
    awaitPromise: true,
  });
  if (res.exceptionDetails) {
    throw new FlashError(
      'ACTION_FAILED',
      res.exceptionDetails.exception?.description ?? res.exceptionDetails.text ?? 'Runtime.callFunctionOn failed',
    );
  }
  return res.result?.value as T;
}

export async function callFunctionOn<T>(
  tab: FlashTab,
  objectId: string,
  functionDeclaration: string,
  args: unknown[] = [],
): Promise<T> {
  return callFunctionOnSession<T>(tab.session, objectId, functionDeclaration, args);
}
