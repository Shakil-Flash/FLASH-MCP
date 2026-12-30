import { FlashError } from '../utils/errors.js';
import { winInputHelper } from './win-helper.js';

export type OsKeyboardAction = 'type' | 'press' | 'hotkey' | 'clear_and_type';

export interface OsKeyboardInput {
  action: OsKeyboardAction;
  text?: string;
  key?: string;
  delayMs?: number;
  repeat?: number;
  submit?: boolean;
}

export interface ParsedChord {
  modifiers: number[]; // Windows virtual-key codes for modifiers
  keyVk: number;
  keyName: string;
}

const MODIFIER_VK: Record<string, number> = {
  ctrl: 0x11,
  control: 0x11,
  alt: 0x12,
  option: 0x12,
  shift: 0x10,
  win: 0x5b,
  meta: 0x5b,
  cmd: 0x5b,
  command: 0x5b,
  super: 0x5b,
};

const SPECIAL_VK: Record<string, number> = {
  enter: 0x0d,
  return: 0x0d,
  tab: 0x09,
  escape: 0x1b,
  esc: 0x1b,
  backspace: 0x08,
  bksp: 0x08,
  delete: 0x2e,
  del: 0x2e,
  insert: 0x2d,
  space: 0x20,
  ' ': 0x20,
  up: 0x26,
  arrowup: 0x26,
  down: 0x28,
  arrowdown: 0x28,
  left: 0x25,
  arrowleft: 0x25,
  right: 0x27,
  arrowright: 0x27,
  home: 0x24,
  end: 0x23,
  pageup: 0x21,
  pgup: 0x21,
  pagedown: 0x22,
  pgdn: 0x22,
  capslock: 0x14,
  printscreen: 0x2c,
  f1: 0x70,
  f2: 0x71,
  f3: 0x72,
  f4: 0x73,
  f5: 0x74,
  f6: 0x75,
  f7: 0x76,
  f8: 0x77,
  f9: 0x78,
  f10: 0x79,
  f11: 0x7a,
  f12: 0x7b,
  plus: 0xbb,
  equal: 0xbb,
  '=': 0xbb,
  minus: 0xbd,
  '-': 0xbd,
  comma: 0xbc,
  ',': 0xbc,
  period: 0xbe,
  '.': 0xbe,
  slash: 0xbf,
  '/': 0xbf,
  semicolon: 0xba,
  ';': 0xba,
  bracketleft: 0xdb,
  '[': 0xdb,
  bracketright: 0xdd,
  ']': 0xdd,
  backslash: 0xdc,
  '\\': 0xdc,
  quote: 0xde,
  "'": 0xde,
  backquote: 0xc0,
  '`': 0xc0,
};

/**
 * Parses a key name or chord such as `"Enter"`, `"Ctrl+L"`, `"Ctrl+Shift+T"`,
 * or `"Alt+Tab"` into Windows virtual-key codes.
 */
export function parseHotkeyChord(chord: string): ParsedChord {
  const raw = chord.trim();
  if (!raw) {
    throw new FlashError('INVALID_INPUT', 'Keyboard chord cannot be empty');
  }
  const parts = raw === '+' ? ['plus'] : raw.split('+').map((p) => p.trim()).filter(Boolean);
  if (parts.length === 0) {
    throw new FlashError('INVALID_INPUT', `Invalid keyboard chord: "${chord}"`);
  }

  const modifiers: number[] = [];
  for (const mod of parts.slice(0, -1)) {
    const vk = MODIFIER_VK[mod.toLowerCase()];
    if (!vk) {
      throw new FlashError('INVALID_INPUT', `Unknown keyboard modifier "${mod}" in "${chord}"`);
    }
    if (!modifiers.includes(vk)) modifiers.push(vk);
  }

  const keyName = parts[parts.length - 1];
  const lower = keyName.toLowerCase();
  if (SPECIAL_VK[lower] !== undefined) {
    return { modifiers, keyVk: SPECIAL_VK[lower], keyName };
  }
  if (keyName.length === 1) {
    const ch = keyName.toUpperCase();
    const code = ch.charCodeAt(0);
    if ((code >= 0x41 && code <= 0x5a) || (code >= 0x30 && code <= 0x39)) {
      return { modifiers, keyVk: code, keyName };
    }
  }
  if (MODIFIER_VK[lower] !== undefined) {
    return { modifiers, keyVk: MODIFIER_VK[lower], keyName };
  }

  throw new FlashError('INVALID_INPUT', `Unsupported key "${keyName}" in "${chord}"`);
}

function runPowerShell(script: string, timeoutMs = 15000): Promise<string> {
  return winInputHelper.run(script, timeoutMs);
}

function toBase64Utf8(text: string): string {
  return Buffer.from(text, 'utf8').toString('base64');
}

/**
 * Controls the real Windows OS keyboard using native `user32.dll` `SendInput`
 * with full Unicode support (zero npm deps, safe against SendKeys escaping).
 * Always gated behind `security.allowDesktopControl`.
 */
export async function executeOsKeyboard(input: OsKeyboardInput): Promise<Record<string, unknown>> {
  const delayMs = Math.max(0, Math.min(300, Math.round(input.delayMs ?? 0)));
  const repeat = Math.max(1, Math.min(100, Math.round(input.repeat ?? 1)));

  switch (input.action) {
    case 'type':
    case 'clear_and_type': {
      const text = input.text ?? '';
      if (!text && input.action === 'type') {
        throw new FlashError('INVALID_INPUT', `${input.action} requires non-empty \`text\``);
      }
      const b64 = toBase64Utf8(text);
      const clearStep =
        input.action === 'clear_and_type'
          ? `[FlashKeyboard]::PressChord([uint16[]]@(0x11), 0x41); Start-Sleep -Milliseconds 20; [FlashKeyboard]::TapVk(0x08, 1); Start-Sleep -Milliseconds 20;`
          : '';
      const typeStep = text
        ? `$txt = [System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String('${b64}'));\n[FlashKeyboard]::TypeUnicode($txt, ${delayMs});`
        : '';
      const enterStep = input.submit ? `Start-Sleep -Milliseconds 15; [FlashKeyboard]::TapVk(0x0D, 1);` : '';
      const timeoutMs = Math.max(15000, Math.min(60000, text.length * (delayMs + 8) + 8000));
      await runPowerShell(`${clearStep}\n${typeStep}\n${enterStep}\nWrite-Output "OK"`, timeoutMs);
      return {
        action: input.action,
        chars: text.length,
        delayMs,
        submit: Boolean(input.submit),
        typed: true,
      };
    }

    case 'press':
    case 'hotkey': {
      const chordStr = input.key ?? input.text ?? '';
      const parsed = parseHotkeyChord(chordStr);
      const modsLiteral = parsed.modifiers.length > 0 ? `@(${parsed.modifiers.join(',')})` : '@()';
      const cmd =
        parsed.modifiers.length > 0
          ? `for ($i=0; $i -lt ${repeat}; $i++) { [FlashKeyboard]::PressChord([uint16[]]${modsLiteral}, ${parsed.keyVk}); if (${repeat} -gt 1) { Start-Sleep -Milliseconds 15 } }`
          : `[FlashKeyboard]::TapVk(${parsed.keyVk}, ${repeat});`;
      await runPowerShell(`${cmd}\nWrite-Output "OK"`);
      return {
        action: input.action,
        key: chordStr,
        repeat,
        pressed: true,
      };
    }
  }
}
