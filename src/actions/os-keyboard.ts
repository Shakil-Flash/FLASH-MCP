import { execFile } from 'node:child_process';
import { FlashError } from '../utils/errors.js';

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

const WIN32_KEYBOARD_TYPE = `
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
using System.Threading;
public static class FlashKeyboard {
  [StructLayout(LayoutKind.Sequential)]
  public struct INPUT {
    public uint type;
    public INPUTUNION U;
  }
  [StructLayout(LayoutKind.Explicit)]
  public struct INPUTUNION {
    [FieldOffset(0)] public MOUSEINPUT mi;
    [FieldOffset(0)] public KEYBDINPUT ki;
  }
  [StructLayout(LayoutKind.Sequential)]
  public struct MOUSEINPUT {
    public int dx; public int dy; public uint mouseData; public uint dwFlags; public uint time; public IntPtr dwExtraInfo;
  }
  [StructLayout(LayoutKind.Sequential)]
  public struct KEYBDINPUT {
    public ushort wVk; public ushort wScan; public uint dwFlags; public uint time; public IntPtr dwExtraInfo;
  }
  const uint INPUT_KEYBOARD = 1;
  const uint KEYEVENTF_KEYUP = 0x0002;
  const uint KEYEVENTF_UNICODE = 0x0004;

  [DllImport("user32.dll", SetLastError = true)]
  public static extern uint SendInput(uint nInputs, INPUT[] pInputs, int cbSize);

  static INPUT MakeVk(ushort vk, bool up) {
    INPUT inp = new INPUT();
    inp.type = INPUT_KEYBOARD;
    inp.U.ki.wVk = vk;
    inp.U.ki.dwFlags = up ? KEYEVENTF_KEYUP : 0;
    return inp;
  }

  static INPUT MakeUnicode(ushort scan, bool up) {
    INPUT inp = new INPUT();
    inp.type = INPUT_KEYBOARD;
    inp.U.ki.wScan = scan;
    inp.U.ki.dwFlags = KEYEVENTF_UNICODE | (up ? KEYEVENTF_KEYUP : 0);
    return inp;
  }

  public static void TapVk(ushort vk, int repeat) {
    int count = Math.Max(1, Math.Min(100, repeat));
    for (int i = 0; i < count; i++) {
      INPUT[] seq = new INPUT[] { MakeVk(vk, false), MakeVk(vk, true) };
      SendInput((uint)seq.Length, seq, Marshal.SizeOf(typeof(INPUT)));
      if (count > 1) Thread.Sleep(18);
    }
  }

  public static void PressChord(ushort[] mods, ushort vk) {
    int len = mods.Length * 2 + 2;
    INPUT[] seq = new INPUT[len];
    int idx = 0;
    for (int i = 0; i < mods.Length; i++) seq[idx++] = MakeVk(mods[i], false);
    seq[idx++] = MakeVk(vk, false);
    seq[idx++] = MakeVk(vk, true);
    for (int i = mods.Length - 1; i >= 0; i--) seq[idx++] = MakeVk(mods[i], true);
    SendInput((uint)seq.Length, seq, Marshal.SizeOf(typeof(INPUT)));
  }

  public static void TypeUnicode(string text, int delayMs) {
    int sz = Marshal.SizeOf(typeof(INPUT));
    foreach (char c in text) {
      if (c == '\\r') continue;
      if (c == '\\n') {
        TapVk(0x0D, 1);
      } else {
        INPUT[] seq = new INPUT[] { MakeUnicode((ushort)c, false), MakeUnicode((ushort)c, true) };
        SendInput(2, seq, sz);
      }
      if (delayMs > 0) Thread.Sleep(delayMs);
    }
  }
}
"@
`;

function runPowerShell(script: string, timeoutMs = 15000): Promise<string> {
  if (process.platform !== 'win32') {
    throw new FlashError('ACTION_FAILED', 'Real OS keyboard control currently supports Windows (win32) only.', {
      hint: 'Use flash_act with action="type" or action="press" for cross-platform in-page typing.',
    });
  }
  return new Promise((resolve, reject) => {
    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', script],
      { timeout: timeoutMs, windowsHide: true },
      (err, stdout, stderr) => {
        if (err) {
          reject(new FlashError('ACTION_FAILED', `OS keyboard command failed: ${stderr?.trim() || err.message}`));
          return;
        }
        resolve(stdout.trim());
      },
    );
  });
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
  const delayMs = Math.max(0, Math.min(300, Math.round(input.delayMs ?? 20)));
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
          ? `[FlashKeyboard]::PressChord([uint16[]]@(0x11), 0x41); Start-Sleep -Milliseconds 30; [FlashKeyboard]::TapVk(0x08, 1); Start-Sleep -Milliseconds 30;`
          : '';
      const typeStep = text
        ? `$txt = [System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String('${b64}'));\n[FlashKeyboard]::TypeUnicode($txt, ${delayMs});`
        : '';
      const enterStep = input.submit ? `Start-Sleep -Milliseconds 30; [FlashKeyboard]::TapVk(0x0D, 1);` : '';
      const timeoutMs = Math.max(15000, Math.min(60000, text.length * (delayMs + 8) + 8000));
      await runPowerShell(`${WIN32_KEYBOARD_TYPE}\n${clearStep}\n${typeStep}\n${enterStep}\nWrite-Output "OK"`, timeoutMs);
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
          ? `for ($i=0; $i -lt ${repeat}; $i++) { [FlashKeyboard]::PressChord([uint16[]]${modsLiteral}, ${parsed.keyVk}); if (${repeat} -gt 1) { Start-Sleep -Milliseconds 25 } }`
          : `[FlashKeyboard]::TapVk(${parsed.keyVk}, ${repeat});`;
      await runPowerShell(`${WIN32_KEYBOARD_TYPE}\n${cmd}\nWrite-Output "OK"`);
      return {
        action: input.action,
        key: chordStr,
        repeat,
        pressed: true,
      };
    }
  }
}
