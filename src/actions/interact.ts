import type { InteractionMode } from '../config/schema.js';
import type { FlashTab } from '../engine/tab.js';
import { FlashError } from '../utils/errors.js';
import { animateVisualCursor } from './cursor.js';
import { callFunctionOnSession, resolveElement } from './resolver.js';
import { delay, waitForCondition } from './waiter.js';

export type ActionType =
  | 'click'
  | 'dblclick'
  | 'right_click'
  | 'hover'
  | 'fill'
  | 'type'
  | 'press'
  | 'select'
  | 'check'
  | 'uncheck'
  | 'clear'
  | 'focus'
  | 'scroll'
  | 'drag'
  | 'upload'
  | 'eval'
  | 'dialog'
  | 'wait_for';

export interface ActionInput {
  action: ActionType;
  target?: string;
  toTarget?: string;
  value?: string;
  values?: string[];
  key?: string;
  deltaX?: number;
  deltaY?: number;
  direction?: 'up' | 'down' | 'left' | 'right' | 'top' | 'bottom';
  files?: string[];
  accept?: boolean;
  promptText?: string;
  expression?: string;
  waitState?: 'visible' | 'hidden' | 'attached' | 'text' | 'url' | 'idle' | 'js' | 'load' | 'timeout';
  mode?: InteractionMode;
  clearFirst?: boolean;
  submit?: boolean;
  force?: boolean;
  timeoutMs?: number;
}

export interface ActionResult {
  action: ActionType;
  ok: boolean;
  message: string;
  healed?: boolean;
  data?: unknown;
  durationMs: number;
}

interface KeySpec {
  key: string;
  code: string;
  windowsVirtualKeyCode: number;
  text?: string;
}

const KEY_MAP: Record<string, KeySpec> = {
  enter: { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r' },
  tab: { key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 },
  escape: { key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 },
  esc: { key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 },
  backspace: { key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8 },
  delete: { key: 'Delete', code: 'Delete', windowsVirtualKeyCode: 46 },
  space: { key: ' ', code: 'Space', windowsVirtualKeyCode: 32, text: ' ' },
  ' ': { key: ' ', code: 'Space', windowsVirtualKeyCode: 32, text: ' ' },
  arrowup: { key: 'ArrowUp', code: 'ArrowUp', windowsVirtualKeyCode: 38 },
  arrowdown: { key: 'ArrowDown', code: 'ArrowDown', windowsVirtualKeyCode: 40 },
  arrowleft: { key: 'ArrowLeft', code: 'ArrowLeft', windowsVirtualKeyCode: 37 },
  arrowright: { key: 'ArrowRight', code: 'ArrowRight', windowsVirtualKeyCode: 39 },
  home: { key: 'Home', code: 'Home', windowsVirtualKeyCode: 36 },
  end: { key: 'End', code: 'End', windowsVirtualKeyCode: 35 },
  pageup: { key: 'PageUp', code: 'PageUp', windowsVirtualKeyCode: 33 },
  pagedown: { key: 'PageDown', code: 'PageDown', windowsVirtualKeyCode: 34 },
};

const MODIFIER_BITS: Record<string, number> = {
  alt: 1,
  control: 2,
  ctrl: 2,
  meta: 4,
  cmd: 4,
  command: 4,
  shift: 8,
};

export async function executeAction(
  tab: FlashTab,
  input: ActionInput,
  options: { defaultMode: InteractionMode; defaultTimeoutMs: number; stabilityMs: number; visualCursor?: boolean },
): Promise<ActionResult> {
  const start = performance.now();
  const mode = input.mode ?? options.defaultMode;
  const timeoutMs = input.timeoutMs ?? options.defaultTimeoutMs;
  const done = (message: string, extra?: { healed?: boolean; data?: unknown }): ActionResult => ({
    action: input.action,
    ok: true,
    message,
    healed: extra?.healed,
    data: extra?.data,
    durationMs: Math.round((performance.now() - start) * 10) / 10,
  });

  switch (input.action) {
    case 'dialog': {
      const accept = input.accept !== false;
      const params: Record<string, unknown> = { accept };
      if (input.promptText !== undefined) params.promptText = input.promptText;
      await tab.session.send('Page.handleJavaScriptDialog', params);
      const prev = tab.activeDialog;
      tab.activeDialog = null;
      return done(`${accept ? 'Accepted' : 'Dismissed'} dialog${prev ? `: "${prev.message}"` : ''}`);
    }

    case 'eval': {
      const expr = input.expression ?? input.value ?? '';
      if (!expr) throw new FlashError('INVALID_INPUT', 'eval requires `expression`');
      const res = await tab.session.send<{
        result?: { value?: unknown; description?: string; type?: string };
        exceptionDetails?: { text?: string; exception?: { description?: string } };
      }>('Runtime.evaluate', {
        expression: expr,
        returnByValue: true,
        awaitPromise: true,
      }, timeoutMs);
      if (res.exceptionDetails) {
        throw new FlashError(
          'ACTION_FAILED',
          res.exceptionDetails.exception?.description ?? res.exceptionDetails.text ?? 'Eval failed',
        );
      }
      const value = res.result && 'value' in res.result ? res.result.value : res.result?.description ?? res.result?.type;
      return done('Evaluated expression', { data: value });
    }

    case 'wait_for': {
      const ws = input.waitState ?? (input.target ? 'visible' : input.value ? 'text' : 'idle');
      let waitRes: { waitedMs: number; detail: string };
      if (ws === 'timeout') {
        waitRes = await waitForCondition(tab, { kind: 'timeout', ms: Number(input.value ?? 500) }, timeoutMs);
      } else if (ws === 'text') {
        waitRes = await waitForCondition(tab, { kind: 'text', text: input.value ?? '' }, timeoutMs);
      } else if (ws === 'url') {
        waitRes = await waitForCondition(tab, { kind: 'url', pattern: input.value ?? '' }, timeoutMs);
      } else if (ws === 'idle') {
        waitRes = await waitForCondition(tab, { kind: 'idle', ms: input.value ? Number(input.value) : 300 }, timeoutMs);
      } else if (ws === 'js') {
        waitRes = await waitForCondition(tab, { kind: 'js', expression: input.expression ?? input.value ?? 'true' }, timeoutMs);
      } else if (ws === 'load') {
        waitRes = await waitForCondition(
          tab,
          { kind: 'load', state: (input.value as 'domcontentloaded' | 'load' | 'networkidle') ?? 'load' },
          timeoutMs,
        );
      } else {
        if (!input.target) throw new FlashError('INVALID_INPUT', 'wait_for selector state requires `target`');
        waitRes = await waitForCondition(
          tab,
          { kind: 'selector', target: input.target, state: ws },
          timeoutMs,
        );
      }
      return done(`Wait satisfied (${waitRes.detail})`, { data: waitRes });
    }

    case 'scroll': {
      if (input.target) {
        const el = await resolveElement(tab, input.target, { scrollIntoView: true });
        return done(`Scrolled "${input.target}" into view`, { healed: el.healed, data: el.box });
      }
      const dir = input.direction;
      const dx = input.deltaX ?? (dir === 'left' ? -500 : dir === 'right' ? 500 : 0);
      const dy = input.deltaY ?? (dir === 'up' ? -600 : dir === 'down' ? 600 : 0);
      if (dir === 'top') {
        await tab.session.send('Runtime.evaluate', { expression: 'window.scrollTo({top:0,behavior:"instant"})' });
      } else if (dir === 'bottom') {
        await tab.session.send('Runtime.evaluate', {
          expression: 'window.scrollTo({top:document.documentElement.scrollHeight,behavior:"instant"})',
        });
      } else {
        await tab.session.send('Input.dispatchMouseEvent', {
          type: 'mouseWheel',
          x: 400,
          y: 300,
          deltaX: dx,
          deltaY: dy || 500,
        });
        await delay(40);
      }
      return done(`Scrolled ${dir ?? `(${dx}, ${dy})`}`);
    }

    case 'press': {
      const chord = input.key ?? input.value ?? '';
      if (!chord) throw new FlashError('INVALID_INPUT', 'press requires `key`');
      if (input.target) {
        const el = await resolveElement(tab, input.target);
        if (options.visualCursor && el.session === tab.session && el.box.width > 0) {
          await animateVisualCursor(tab, {
            x: el.box.cx,
            y: el.box.cy,
            click: false,
            label: `press ${chord}`,
            durationMs: 140,
          });
        }
        await focusObject(tab, el.objectId);
      } else if (options.visualCursor) {
        await animateVisualCursor(tab, {
          x: 120,
          y: 120,
          click: false,
          label: `press ${chord}`,
          durationMs: 100,
        }).catch(() => undefined);
      }
      await dispatchKeyChord(tab, chord);
      if (options.stabilityMs > 0) await delay(Math.min(options.stabilityMs, 40));
      return done(`Pressed ${chord}`);
    }

    case 'click':
    case 'dblclick':
    case 'right_click': {
      if (!input.target) throw new FlashError('INVALID_INPUT', `${input.action} requires \`target\``);
      const el = await resolveElement(tab, input.target);
      const button = input.action === 'right_click' ? 'right' : 'left';
      const clickCount = input.action === 'dblclick' ? 2 : 1;

      if (el.box.width > 0 && el.box.height > 0) {
        const s = el.session;
        if (options.visualCursor && s === tab.session) {
          await animateVisualCursor(tab, {
            x: el.box.cx,
            y: el.box.cy,
            click: true,
            label: `${input.action} ${input.target}`,
            durationMs: mode === 'human' ? 320 : 180,
          });
        }
        if (s !== tab.session) {
          // OOPIF elements receive events/clicks cleanly inside their own DOM context
          await callFunctionOnSession(
            s,
            el.objectId,
            `function(clicks) {
              this.focus?.();
              this.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
              this.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true }));
              this.click?.();
              if (clicks === 2) this.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true }));
            }`,
            [clickCount],
          );
          return done(`${input.action} on ${input.target} (OOPIF${el.healed ? ', auto-healed' : ''})`, { healed: el.healed });
        }
        if (mode === 'human') {
          await moveMouseHuman(tab, el.box.cx, el.box.cy);
        } else {
          await tab.session.send('Input.dispatchMouseEvent', {
            type: 'mouseMoved',
            x: el.box.cx,
            y: el.box.cy,
          });
        }
        await tab.session.send('Input.dispatchMouseEvent', {
          type: 'mousePressed',
          x: el.box.cx,
          y: el.box.cy,
          button,
          clickCount,
        });
        // A synchronous alert/confirm/prompt inside click handler pauses mouseReleased ack until dialog closes.
        let dialogOpened = false;
        await new Promise<void>((resolve) => {
          const unsub = tab.session.on('Page.javascriptDialogOpening', () => {
            dialogOpened = true;
            unsub();
            resolve();
          });
          void tab.session
            .send('Input.dispatchMouseEvent', {
              type: 'mouseReleased',
              x: el.box.cx,
              y: el.box.cy,
              button,
              clickCount,
            })
            .catch(() => undefined)
            .finally(() => {
              unsub();
              resolve();
            });
        });
        if (dialogOpened) {
          return done(
            `${input.action} on ${input.target} opened ${tab.activeDialog?.type ?? 'js'} dialog${tab.activeDialog?.message ? `: "${tab.activeDialog.message}"` : ''}`,
            { healed: el.healed },
          );
        }
      } else if (input.force) {
        await callFunctionOnSession(el.session, el.objectId, 'function() { this.click(); }');
      } else {
        throw new FlashError('ACTION_FAILED', `Target "${input.target}" has zero bounding box (not visible)`, {
          recoverable: true,
          hint: 'Scroll into view, wait for visibility, or pass force=true.',
        });
      }
      if (options.stabilityMs > 0) await delay(Math.min(options.stabilityMs, 60));
      return done(`${input.action} on ${input.target}${el.healed ? ' (auto-healed)' : ''}`, { healed: el.healed });
    }

    case 'hover': {
      if (!input.target) throw new FlashError('INVALID_INPUT', 'hover requires `target`');
      const el = await resolveElement(tab, input.target);
      if (options.visualCursor && el.session === tab.session) {
        await animateVisualCursor(tab, {
          x: el.box.cx,
          y: el.box.cy,
          click: false,
          label: `hover ${input.target}`,
          durationMs: mode === 'human' ? 300 : 160,
        });
      }
      if (mode === 'human') {
        await moveMouseHuman(tab, el.box.cx, el.box.cy);
      } else {
        await tab.session.send('Input.dispatchMouseEvent', {
          type: 'mouseMoved',
          x: el.box.cx,
          y: el.box.cy,
        });
      }
      return done(`Hovered ${input.target}`, { healed: el.healed });
    }

    case 'focus': {
      if (!input.target) throw new FlashError('INVALID_INPUT', 'focus requires `target`');
      const el = await resolveElement(tab, input.target);
      await el.session.send('Runtime.evaluate', { expression: '0' }).catch(() => undefined);
      await callFunctionOnSession(el.session, el.objectId, 'function() { this.focus?.(); }');
      return done(`Focused ${input.target}`, { healed: el.healed });
    }

    case 'clear': {
      if (!input.target) throw new FlashError('INVALID_INPUT', 'clear requires `target`');
      const el = await resolveElement(tab, input.target);
      await callFunctionOnSession(
        el.session,
        el.objectId,
        `function() {
          if (this.isContentEditable) {
            this.innerHTML = '';
            this.dispatchEvent(new Event('input', { bubbles: true }));
            return;
          }
          const proto = this.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
          const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
          if (setter) setter.call(this, '');
          else if ('value' in this) this.value = '';
          this.dispatchEvent(new Event('input', { bubbles: true }));
          this.dispatchEvent(new Event('change', { bubbles: true }));
        }`,
      );
      return done(`Cleared ${input.target}`, { healed: el.healed });
    }

    case 'fill': {
      if (!input.target) throw new FlashError('INVALID_INPUT', 'fill requires `target`');
      const text = input.value ?? '';
      const el = await resolveElement(tab, input.target);
      if (options.visualCursor && el.session === tab.session && el.box.width > 0) {
        await animateVisualCursor(tab, {
          x: el.box.cx,
          y: el.box.cy,
          click: true,
          label: `fill ${input.target}`,
          durationMs: 140,
        });
      }
      await callFunctionOnSession(el.session, el.objectId, 'function() { this.focus?.(); }');

      // Fast atomic native-setter fill that plays nicely with React/Vue/Svelte controlled inputs!
      const setOk = await callFunctionOnSession<boolean>(
        el.session,
        el.objectId,
        `function(val) {
          if (this.isContentEditable) {
            this.focus();
            document.execCommand('selectAll', false, null);
            document.execCommand('insertText', false, val);
            return true;
          }
          const tag = this.tagName;
          if (tag === 'INPUT' || tag === 'TEXTAREA') {
            const proto = tag === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
            const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
            if (setter) setter.call(this, val);
            else this.value = val;
            this.dispatchEvent(new Event('input', { bubbles: true }));
            this.dispatchEvent(new Event('change', { bubbles: true }));
            return true;
          }
          return false;
        }`,
        [text],
      );

      if (!setOk) {
        await clearElementValue(tab, el.objectId);
        await tab.session.send('Input.insertText', { text });
      }
      if (input.submit) {
        await dispatchKeyChord(tab, 'Enter');
      }
      return done(`Filled ${input.target} (${text.length} chars)${input.submit ? ' + Enter' : ''}`, {
        healed: el.healed,
      });
    }

    case 'type': {
      if (!input.target) throw new FlashError('INVALID_INPUT', 'type requires `target`');
      const text = input.value ?? '';
      const el = await resolveElement(tab, input.target);
      const preview = text.length > 22 ? `${text.slice(0, 22)}…` : text;
      if (options.visualCursor && el.session === tab.session && el.box.width > 0) {
        await animateVisualCursor(tab, {
          x: el.box.cx,
          y: el.box.cy,
          click: true,
          label: `type "${preview}"`,
          durationMs: mode === 'human' ? 260 : 180,
        });
      }
      await focusObject(tab, el.objectId);
      if (input.clearFirst) {
        await clearElementValue(tab, el.objectId);
      }
      if (mode === 'human' || options.visualCursor) {
        for (const ch of text) {
          await tab.session.send('Input.insertText', { text: ch });
          await delay(mode === 'human' ? 26 + Math.floor(Math.random() * 34) : 16);
        }
      } else {
        await tab.session.send('Input.insertText', { text });
      }
      if (input.submit) {
        if (options.visualCursor && el.session === tab.session && el.box.width > 0) {
          await animateVisualCursor(tab, {
            x: el.box.cx,
            y: el.box.cy,
            click: false,
            label: 'press Enter',
            durationMs: 120,
          });
        }
        await dispatchKeyChord(tab, 'Enter');
      }
      return done(`Typed ${text.length} chars into ${input.target}${input.submit ? ' + Enter' : ''}`, {
        healed: el.healed,
      });
    }

    case 'select': {
      if (!input.target) throw new FlashError('INVALID_INPUT', 'select requires `target`');
      const wanted = input.values ?? (input.value !== undefined ? [input.value] : []);
      if (wanted.length === 0) throw new FlashError('INVALID_INPUT', 'select requires `value` or `values`');
      const el = await resolveElement(tab, input.target);
      const selected = await callFunctionOnSession<string[]>(
        el.session,
        el.objectId,
        `function(targets) {
          if (this.tagName !== 'SELECT') return null;
          const opts = Array.from(this.options);
          const picked = [];
          for (const opt of opts) {
            const match = targets.some((t) => opt.value === t || opt.text.trim() === t || opt.label === t);
            opt.selected = match;
            if (match) picked.push(opt.value);
          }
          if (picked.length === 0) return [];
          this.dispatchEvent(new Event('input', { bubbles: true }));
          this.dispatchEvent(new Event('change', { bubbles: true }));
          return picked;
        }`,
        [wanted],
      );
      if (selected === null) {
        throw new FlashError('ACTION_FAILED', `Target "${input.target}" is not a <select> element`);
      }
      if (selected.length === 0) {
        throw new FlashError('ELEMENT_NOT_FOUND', `No matching option found for ${JSON.stringify(wanted)}`);
      }
      return done(`Selected ${JSON.stringify(selected)} on ${input.target}`, { healed: el.healed, data: selected });
    }

    case 'check':
    case 'uncheck': {
      if (!input.target) throw new FlashError('INVALID_INPUT', `${input.action} requires \`target\``);
      const desired = input.action === 'check';
      const el = await resolveElement(tab, input.target);
      const changed = await callFunctionOnSession<boolean>(
        el.session,
        el.objectId,
        `function(want) {
          if (typeof this.checked === 'boolean') {
            if (this.checked === want) return false;
            this.click();
            if (this.checked !== want) {
              this.checked = want;
              this.dispatchEvent(new Event('input', { bubbles: true }));
              this.dispatchEvent(new Event('change', { bubbles: true }));
            }
            return true;
          }
          const aria = this.getAttribute('aria-checked');
          if (aria !== null) {
            const cur = aria === 'true';
            if (cur === want) return false;
            this.click();
            return true;
          }
          this.click();
          return true;
        }`,
        [desired],
      );
      return done(`${desired ? 'Checked' : 'Unchecked'} ${input.target}${changed ? '' : ' (already set)'}`, {
        healed: el.healed,
      });
    }

    case 'drag': {
      if (!input.target || !input.toTarget) {
        throw new FlashError('INVALID_INPUT', 'drag requires both `target` and `toTarget`');
      }
      const from = await resolveElement(tab, input.target);
      const to = await resolveElement(tab, input.toTarget);
      if (options.visualCursor && from.session === tab.session) {
        await animateVisualCursor(tab, { x: from.box.cx, y: from.box.cy, label: `drag ${input.target}`, durationMs: 150 });
        await animateVisualCursor(tab, { x: to.box.cx, y: to.box.cy, click: true, label: `drop ${input.toTarget}`, durationMs: 260 });
      }
      await tab.session.send('Input.dispatchMouseEvent', {
        type: 'mouseMoved',
        x: from.box.cx,
        y: from.box.cy,
      });
      await tab.session.send('Input.dispatchMouseEvent', {
        type: 'mousePressed',
        x: from.box.cx,
        y: from.box.cy,
        button: 'left',
        clickCount: 1,
      });
      const steps = mode === 'human' ? 12 : 4;
      for (let i = 1; i <= steps; i++) {
        const t = i / steps;
        await tab.session.send('Input.dispatchMouseEvent', {
          type: 'mouseMoved',
          x: Math.round(from.box.cx + (to.box.cx - from.box.cx) * t),
          y: Math.round(from.box.cy + (to.box.cy - from.box.cy) * t),
          buttons: 1,
        });
        if (mode === 'human') await delay(12);
      }
      await tab.session.send('Input.dispatchMouseEvent', {
        type: 'mouseReleased',
        x: to.box.cx,
        y: to.box.cy,
        button: 'left',
        clickCount: 1,
      });
      return done(`Dragged ${input.target} -> ${input.toTarget}`);
    }

    case 'upload': {
      if (!input.target) throw new FlashError('INVALID_INPUT', 'upload requires `target`');
      const files = input.files ?? (input.value ? [input.value] : []);
      if (files.length === 0) throw new FlashError('INVALID_INPUT', 'upload requires `files`');
      const el = await resolveElement(tab, input.target);
      if (!el.backendDOMNodeId) {
        throw new FlashError('ACTION_FAILED', `Could not resolve backendDOMNodeId for upload target ${input.target}`);
      }
      await tab.session.send('DOM.setFileInputFiles', {
        files,
        backendNodeId: el.backendDOMNodeId,
      });
      return done(`Uploaded ${files.length} file(s) to ${input.target}`, { healed: el.healed });
    }
  }
}

async function focusObject(tab: FlashTab, objectId: string): Promise<void> {
  await callFunctionOnSession(tab.session, objectId, 'function() { this.focus?.(); }');
}

async function clearElementValue(tab: FlashTab, objectId: string): Promise<void> {
  await callFunctionOnSession(
    tab.session,
    objectId,
    `function() {
      if (this.isContentEditable) {
        this.innerHTML = '';
        this.dispatchEvent(new Event('input', { bubbles: true }));
        return;
      }
      const proto = this.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
      if (setter) setter.call(this, '');
      else if ('value' in this) this.value = '';
      this.dispatchEvent(new Event('input', { bubbles: true }));
      this.dispatchEvent(new Event('change', { bubbles: true }));
    }`,
  );
}

async function moveMouseHuman(tab: FlashTab, targetX: number, targetY: number): Promise<void> {
  const startX = Math.max(0, targetX - 60);
  const startY = Math.max(0, targetY - 40);
  const steps = 6;
  for (let i = 1; i <= steps; i++) {
    const t = i / steps;
    const ease = 1 - (1 - t) ** 2;
    await tab.session.send('Input.dispatchMouseEvent', {
      type: 'mouseMoved',
      x: Math.round(startX + (targetX - startX) * ease),
      y: Math.round(startY + (targetY - startY) * ease),
    });
    await delay(10);
  }
}

export async function dispatchKeyChord(tab: FlashTab, chord: string): Promise<void> {
  const parts = chord
    .split('+')
    .map((p) => p.trim())
    .filter(Boolean);
  let modifiers = 0;
  let keyPart = parts[parts.length - 1] ?? chord;
  for (const mod of parts.slice(0, -1)) {
    modifiers |= MODIFIER_BITS[mod.toLowerCase()] ?? 0;
  }

  const mapped = KEY_MAP[keyPart.toLowerCase()];
  const key = mapped?.key ?? (keyPart.length === 1 ? keyPart : keyPart);
  const code =
    mapped?.code ??
    (keyPart.length === 1
      ? /[a-z]/i.test(keyPart)
        ? `Key${keyPart.toUpperCase()}`
        : /[0-9]/.test(keyPart)
          ? `Digit${keyPart}`
          : keyPart
      : keyPart);
  const vk = mapped?.windowsVirtualKeyCode ?? (keyPart.length === 1 ? keyPart.toUpperCase().charCodeAt(0) : 0);

  await tab.session.send('Input.dispatchKeyEvent', {
    type: mapped?.text || (key.length === 1 && modifiers === 0) ? 'keyDown' : 'rawKeyDown',
    modifiers,
    key,
    code,
    windowsVirtualKeyCode: vk,
    nativeVirtualKeyCode: vk,
    ...(modifiers === 0 && mapped?.text ? { text: mapped.text } : {}),
    ...(modifiers === 0 && !mapped && key.length === 1 ? { text: key } : {}),
  });
  await tab.session.send('Input.dispatchKeyEvent', {
    type: 'keyUp',
    modifiers,
    key,
    code,
    windowsVirtualKeyCode: vk,
    nativeVirtualKeyCode: vk,
  });
}
