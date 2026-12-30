import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { FlashError } from '../utils/errors.js';

const BOOTSTRAP_SCRIPT = `
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
using System.Threading;
public static class FlashMouse {
  [StructLayout(LayoutKind.Sequential)]
  public struct POINT { public int X; public int Y; }
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int X, int Y);
  [DllImport("user32.dll")] public static extern bool GetCursorPos(out POINT lpPoint);
  [DllImport("user32.dll")] public static extern void mouse_event(uint dwFlags, int dx, int dy, int dwData, UIntPtr dwExtraInfo);
  [DllImport("user32.dll")] public static extern int GetSystemMetrics(int nIndex);
}
public static class FlashKeyboard {
  [StructLayout(LayoutKind.Sequential)]
  public struct INPUT { public uint type; public INPUTUNION U; }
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
    INPUT inp = new INPUT(); inp.type = INPUT_KEYBOARD; inp.U.ki.wVk = vk; inp.U.ki.dwFlags = up ? KEYEVENTF_KEYUP : 0; return inp;
  }
  static INPUT MakeUnicode(ushort scan, bool up) {
    INPUT inp = new INPUT(); inp.type = INPUT_KEYBOARD; inp.U.ki.wScan = scan; inp.U.ki.dwFlags = KEYEVENTF_UNICODE | (up ? KEYEVENTF_KEYUP : 0); return inp;
  }
  public static void TapVk(ushort vk, int repeat) {
    int count = Math.Max(1, Math.Min(100, repeat));
    int sz = Marshal.SizeOf(typeof(INPUT));
    for (int i = 0; i < count; i++) {
      INPUT[] seq = new INPUT[] { MakeVk(vk, false), MakeVk(vk, true) };
      SendInput(2, seq, sz);
      if (count > 1) Thread.Sleep(10);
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
    if (delayMs <= 0) {
      var list = new System.Collections.Generic.List<INPUT>(text.Length * 2);
      foreach (char c in text) {
        if (c == '\\r') continue;
        if (c == '\\n') { list.Add(MakeVk(0x0D, false)); list.Add(MakeVk(0x0D, true)); }
        else { list.Add(MakeUnicode((ushort)c, false)); list.Add(MakeUnicode((ushort)c, true)); }
      }
      if (list.Count > 0) SendInput((uint)list.Count, list.ToArray(), sz);
      return;
    }
    foreach (char c in text) {
      if (c == '\\r') continue;
      if (c == '\\n') { TapVk(0x0D, 1); }
      else { INPUT[] seq = new INPUT[] { MakeUnicode((ushort)c, false), MakeUnicode((ushort)c, true) }; SendInput(2, seq, sz); }
      Thread.Sleep(delayMs);
    }
  }
}
"@
[Console]::Out.WriteLine("__FLASH_READY__")
[Console]::Out.Flush()
while (($line = [Console]::In.ReadLine()) -ne $null) {
  if ($line -eq "__EXIT__") { break }
  $parts = $line -split "\\t", 2
  $id = $parts[0]
  $b64 = if ($parts.Length -gt 1) { $parts[1] } else { "" }
  try {
    $cmd = [System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String($b64))
    $res = (Invoke-Expression $cmd | Out-String).Trim()
    $outB64 = [System.Convert]::ToBase64String([System.Text.Encoding]::UTF8.GetBytes($res))
    [Console]::Out.WriteLine("$id\`tOK\`t$outB64")
  } catch {
    $errB64 = [System.Convert]::ToBase64String([System.Text.Encoding]::UTF8.GetBytes($_.Exception.Message))
    [Console]::Out.WriteLine("$id\`tERR\`t$errB64")
  }
  [Console]::Out.Flush()
}
`;

interface PendingReq {
  resolve: (val: string) => void;
  reject: (err: Error) => void;
  timer: NodeJS.Timeout;
}

class WinHelperDaemon {
  private proc: ChildProcessWithoutNullStreams | null = null;
  private readyPromise: Promise<void> | null = null;
  private nextId = 1;
  private pending = new Map<string, PendingReq>();
  private buf = '';

  private ensureStarted(): Promise<void> {
    if (process.platform !== 'win32') {
      throw new FlashError('ACTION_FAILED', 'Real OS mouse/keyboard control currently supports Windows (win32) only.');
    }
    if (this.proc && !this.proc.killed && this.readyPromise) return this.readyPromise;

    this.buf = '';
    const proc = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', '-'], {
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    this.proc = proc;

    this.readyPromise = new Promise<void>((resolve, reject) => {
      let ready = false;
      const failTimer = setTimeout(() => {
        if (!ready) reject(new FlashError('ACTION_FAILED', 'Timed out initializing Windows input helper'));
      }, 10000);

      proc.stdout.on('data', (chunk: Buffer) => {
        this.buf += chunk.toString('utf8');
        let idx: number;
        while ((idx = this.buf.indexOf('\n')) !== -1) {
          const line = this.buf.slice(0, idx).replace(/\r$/, '');
          this.buf = this.buf.slice(idx + 1);
          if (!ready && line.trim() === '__FLASH_READY__') {
            ready = true;
            clearTimeout(failTimer);
            resolve();
            continue;
          }
          const sep = line.indexOf('\t');
          if (sep === -1) continue;
          const id = line.slice(0, sep);
          const rest = line.slice(sep + 1);
          const sep2 = rest.indexOf('\t');
          const status = sep2 === -1 ? rest : rest.slice(0, sep2);
          const payloadB64 = sep2 === -1 ? '' : rest.slice(sep2 + 1);
          const payload = payloadB64 ? Buffer.from(payloadB64, 'base64').toString('utf8') : '';
          const p = this.pending.get(id);
          if (!p) continue;
          this.pending.delete(id);
          clearTimeout(p.timer);
          if (status === 'OK') p.resolve(payload);
          else p.reject(new FlashError('ACTION_FAILED', `OS input command failed: ${payload}`));
        }
      });

      proc.once('exit', () => {
        if (this.proc === proc) {
          this.proc = null;
          this.readyPromise = null;
        }
        clearTimeout(failTimer);
        if (!ready) reject(new FlashError('ACTION_FAILED', 'Windows input helper exited before ready'));
        for (const [id, p] of this.pending) {
          clearTimeout(p.timer);
          p.reject(new FlashError('ACTION_FAILED', 'Windows input helper exited'));
          this.pending.delete(id);
        }
      });

      proc.stdin.write(`${BOOTSTRAP_SCRIPT}\n`);
      proc.unref();
      (proc.stdin as { unref?: () => void }).unref?.();
      (proc.stdout as { unref?: () => void }).unref?.();
      (proc.stderr as { unref?: () => void }).unref?.();
    });

    return this.readyPromise;
  }

  async run(psCommand: string, timeoutMs = 15000): Promise<string> {
    await this.ensureStarted();
    const id = String(this.nextId++);
    const b64 = Buffer.from(psCommand, 'utf8').toString('base64');
    return new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new FlashError('ACTION_FAILED', `OS input command timed out after ${timeoutMs}ms`));
      }, timeoutMs);
      this.pending.set(id, {
        resolve: (v) => {
          if (this.pending.size === 0) (this.proc?.stdout as { unref?: () => void } | undefined)?.unref?.();
          resolve(v);
        },
        reject: (e) => {
          if (this.pending.size === 0) (this.proc?.stdout as { unref?: () => void } | undefined)?.unref?.();
          reject(e);
        },
        timer,
      });
      (this.proc?.stdout as { ref?: () => void } | undefined)?.ref?.();
      this.proc!.stdin.write(`${id}\t${b64}\n`);
    });
  }
}

export const winInputHelper = new WinHelperDaemon();
