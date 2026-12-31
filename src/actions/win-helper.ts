import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { FlashError } from '../utils/errors.js';

export type WinOp =
  | 'mouse'
  | 'keyboard'
  | 'window'
  | 'screen'
  | 'uia'
  | 'dpapi'
  | 'ocr'
  | 'clipboard'
  | 'app'
  | 'notify'
  | 'release_keys'
  | 'ping';

// Typed, allowlisted Win32 + UIA + DPAPI daemon script.
// Uses Per-Monitor DPI Awareness v2 and strict op dispatch (zero Invoke-Expression!).
const BOOTSTRAP_SCRIPT = `
Add-Type -AssemblyName System.Drawing
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Security
try { Add-Type -AssemblyName UIAutomationClient } catch {}
try { Add-Type -AssemblyName UIAutomationTypes } catch {}

Add-Type -ReferencedAssemblies System.Drawing,System.Windows.Forms,System.Security -TypeDefinition @"
using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Imaging;
using System.IO;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Threading;
using System.Windows.Forms;

public static class FlashWin {
  [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X; public int Y; }
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int L; public int T; public int R; public int B; }
  [StructLayout(LayoutKind.Sequential)] public struct INPUT { public uint type; public INPUTUNION U; }
  [StructLayout(LayoutKind.Explicit)] public struct INPUTUNION {
    [FieldOffset(0)] public MOUSEINPUT mi;
    [FieldOffset(0)] public KEYBDINPUT ki;
  }
  [StructLayout(LayoutKind.Sequential)] public struct MOUSEINPUT {
    public int dx; public int dy; public uint mouseData; public uint dwFlags; public uint time; public IntPtr dwExtraInfo;
  }
  [StructLayout(LayoutKind.Sequential)] public struct KEYBDINPUT {
    public ushort wVk; public ushort wScan; public uint dwFlags; public uint time; public IntPtr dwExtraInfo;
  }
  public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);

  [DllImport("user32.dll")] public static extern bool SetProcessDpiAwarenessContext(IntPtr dpiContext);
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int X, int Y);
  [DllImport("user32.dll")] public static extern bool GetCursorPos(out POINT lpPoint);
  [DllImport("user32.dll")] public static extern void mouse_event(uint dwFlags, int dx, int dy, int dwData, UIntPtr dwExtraInfo);
  [DllImport("user32.dll")] public static extern int GetSystemMetrics(int nIndex);
  [DllImport("user32.dll", SetLastError = true)] public static extern uint SendInput(uint nInputs, INPUT[] pInputs, int cbSize);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumWindowsProc lpEnumFunc, IntPtr lParam);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool IsZoomed(IntPtr hWnd);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr hWnd, StringBuilder lpString, int nMaxCount);
  [DllImport("user32.dll")] public static extern int GetWindowTextLength(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
  [DllImport("user32.dll")] public static extern bool MoveWindow(IntPtr hWnd, int X, int Y, int nWidth, int nHeight, bool bRepaint);
  [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr hWnd, IntPtr hWndInsertAfter, int X, int Y, int cx, int cy, uint uFlags);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hWnd, out RECT lpRect);
  [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr hWnd, uint Msg, IntPtr wParam, IntPtr lParam);
  [DllImport("user32.dll")] public static extern bool AttachThreadInput(uint idAttach, uint idAttachTo, bool fAttach);
  [DllImport("kernel32.dll")] public static extern uint GetCurrentThreadId();

  public static void EnablePerMonitorDpiV2() {
    try { SetProcessDpiAwarenessContext(new IntPtr(-4)); } catch {}
  }

  public static void SmoothMove(int tx, int ty, int durationMs) {
    POINT pt; GetCursorPos(out pt);
    int sx = pt.X; int sy = pt.Y;
    if (durationMs <= 0) { SetCursorPos(tx, ty); return; }
    int steps = Math.Max(1, Math.Min(80, durationMs / 12));
    int sleepMs = Math.Max(2, Math.Min(25, durationMs / steps));
    for (int i = 1; i <= steps; i++) {
      double t = (double)i / steps;
      double e = t < 0.5 ? 2 * t * t : 1 - Math.Pow(-2 * t + 2, 2) / 2;
      SetCursorPos((int)Math.Round(sx + (tx - sx) * e), (int)Math.Round(sy + (ty - sy) * e));
      Thread.Sleep(sleepMs);
    }
  }

  static INPUT MakeVk(ushort vk, bool up) {
    INPUT inp = new INPUT(); inp.type = 1; inp.U.ki.wVk = vk; inp.U.ki.dwFlags = up ? 0x0002u : 0u; return inp;
  }
  static INPUT MakeUnicode(ushort scan, bool up) {
    INPUT inp = new INPUT(); inp.type = 1; inp.U.ki.wScan = scan; inp.U.ki.dwFlags = 0x0004u | (up ? 0x0002u : 0u); return inp;
  }
  public static void TapVk(ushort vk, int repeat) {
    int count = Math.Max(1, Math.Min(100, repeat));
    int sz = Marshal.SizeOf(typeof(INPUT));
    for (int i = 0; i < count; i++) {
      SendInput(2, new INPUT[] { MakeVk(vk, false), MakeVk(vk, true) }, sz);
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
      var list = new List<INPUT>(text.Length * 2);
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
      if (c == '\\n') TapVk(0x0D, 1);
      else SendInput(2, new INPUT[] { MakeUnicode((ushort)c, false), MakeUnicode((ushort)c, true) }, sz);
      Thread.Sleep(delayMs);
    }
  }

  public static bool ForceFocus(IntPtr hWnd) {
    if (hWnd == IntPtr.Zero) return false;
    if (IsIconic(hWnd)) ShowWindow(hWnd, 9);
    if (SetForegroundWindow(hWnd) && GetForegroundWindow() == hWnd) return true;
    uint curTid = GetCurrentThreadId();
    uint pid;
    uint fgTid = GetWindowThreadProcessId(GetForegroundWindow(), out pid);
    uint tgTid = GetWindowThreadProcessId(hWnd, out pid);
    AttachThreadInput(curTid, fgTid, true);
    AttachThreadInput(curTid, tgTid, true);
    try {
      SetForegroundWindow(hWnd);
      ShowWindow(hWnd, 5);
    } finally {
      AttachThreadInput(curTid, tgTid, false);
      AttachThreadInput(curTid, fgTid, false);
    }
    for (int i = 0; i < 6; i++) {
      if (GetForegroundWindow() == hWnd) return true;
      Thread.Sleep(35);
    }
    return GetForegroundWindow() == hWnd;
  }

  public static string CaptureRegionBase64(int x, int y, int w, int h, string format, int quality, int maxWidth, out int outW, out int outH) {
    using (var bmp = new Bitmap(w, h, PixelFormat.Format32bppArgb)) {
      using (var g = Graphics.FromImage(bmp)) {
        g.CopyFromScreen(x, y, 0, 0, new Size(w, h), CopyPixelOperation.SourceCopy);
      }
      Bitmap finalBmp = bmp;
      bool ownsFinal = false;
      if (maxWidth > 0 && w > maxWidth) {
        int nh = Math.Max(1, (int)Math.Round((double)h * maxWidth / w));
        finalBmp = new Bitmap(maxWidth, nh);
        ownsFinal = true;
        using (var g2 = Graphics.FromImage(finalBmp)) {
          g2.InterpolationMode = System.Drawing.Drawing2D.InterpolationMode.HighQualityBicubic;
          g2.DrawImage(bmp, 0, 0, maxWidth, nh);
        }
      }
      outW = finalBmp.Width;
      outH = finalBmp.Height;
      try {
        using (var ms = new MemoryStream()) {
          if (format == "png") {
            finalBmp.Save(ms, ImageFormat.Png);
          } else {
            ImageCodecInfo jpg = null;
            foreach (var c in ImageCodecInfo.GetImageEncoders()) { if (c.MimeType == "image/jpeg") { jpg = c; break; } }
            var ep = new EncoderParameters(1);
            ep.Param[0] = new EncoderParameter(System.Drawing.Imaging.Encoder.Quality, (long)Math.Max(20, Math.Min(98, quality)));
            if (jpg != null) finalBmp.Save(ms, jpg, ep);
            else finalBmp.Save(ms, ImageFormat.Jpeg);
          }
          return Convert.ToBase64String(ms.ToArray());
        }
      } finally {
        if (ownsFinal) finalBmp.Dispose();
      }
    }
  }

  public static string ProtectDpapi(string dataB64, string entropyB64) {
    byte[] raw = Convert.FromBase64String(dataB64);
    byte[] ent = string.IsNullOrEmpty(entropyB64) ? null : Convert.FromBase64String(entropyB64);
    byte[] enc = ProtectedData.Protect(raw, ent, DataProtectionScope.CurrentUser);
    return Convert.ToBase64String(enc);
  }

  public static void ReleaseAllModifiers() {
    ushort[] mods = new ushort[] { 0x11, 0xA2, 0xA3, 0x12, 0xA4, 0xA5, 0x10, 0xA0, 0xA1, 0x5B, 0x5C };
    int sz = Marshal.SizeOf(typeof(INPUT));
    var list = new List<INPUT>(mods.Length);
    foreach (var vk in mods) list.Add(MakeVk(vk, true));
    SendInput((uint)list.Count, list.ToArray(), sz);
  }

  public static string UnprotectDpapi(string dataB64, string entropyB64) {
    byte[] enc = Convert.FromBase64String(dataB64);
    byte[] ent = string.IsNullOrEmpty(entropyB64) ? null : Convert.FromBase64String(entropyB64);
    byte[] raw = ProtectedData.Unprotect(enc, ent, DataProtectionScope.CurrentUser);
    return Convert.ToBase64String(raw);
  }
}
"@

[FlashWin]::EnablePerMonitorDpiV2()

function Get-OpenWindowsList {
  $list = New-Object System.Collections.ArrayList
  $fg = [FlashWin]::GetForegroundWindow()
  $cb = [FlashWin+EnumWindowsProc]{
    param($hWnd, $lParam)
    if (-not [FlashWin]::IsWindowVisible($hWnd)) { return $true }
    $len = [FlashWin]::GetWindowTextLength($hWnd)
    if ($len -le 0) { return $true }
    $sb = New-Object System.Text.StringBuilder ($len + 1)
    [FlashWin]::GetWindowText($hWnd, $sb, $sb.Capacity) | Out-Null
    $title = $sb.ToString()
    if ([string]::IsNullOrWhiteSpace($title)) { return $true }
    [uint32]$winPid = 0
    [FlashWin]::GetWindowThreadProcessId($hWnd, [ref]$winPid) | Out-Null
    $pname = ""
    try { $pname = (Get-Process -Id $winPid -ErrorAction Stop).ProcessName } catch {}
    $r = New-Object FlashWin+RECT
    [FlashWin]::GetWindowRect($hWnd, [ref]$r) | Out-Null
    [void]$list.Add(@{
      hwnd = ("0x{0:X}" -f $hWnd.ToInt64())
      hwndNum = $hWnd.ToInt64()
      pid = [int]$winPid
      processName = $pname
      title = $title
      rect = @{ x = $r.L; y = $r.T; w = ($r.R - $r.L); h = ($r.B - $r.T) }
      minimized = [FlashWin]::IsIconic($hWnd)
      maximized = [FlashWin]::IsZoomed($hWnd)
      foreground = ($hWnd -eq $fg)
    })
    return $true
  }
  [FlashWin]::EnumWindows($cb, [IntPtr]::Zero) | Out-Null
  return $list.ToArray()
}

function Resolve-TargetWindow($p) {
  if ($p.hwnd) {
    $s = [string]$p.hwnd
    if ($s.StartsWith("0x") -or $s.StartsWith("0X")) { return [IntPtr][Convert]::ToInt64($s.Substring(2), 16) }
    return [IntPtr][Convert]::ToInt64($s)
  }
  $wins = @(Get-OpenWindowsList)
  if ($p.pid) {
    $m = $wins | Where-Object { $_.pid -eq [int]$p.pid } | Select-Object -First 1
    if ($m) { return [IntPtr][long]$m.hwndNum }
  }
  if ($p.processName) {
    $pn = ([string]$p.processName).ToLower()
    $m = $wins | Where-Object { $_.processName.ToLower() -like "*$pn*" } | Select-Object -First 1
    if ($m) { return [IntPtr][long]$m.hwndNum }
  }
  if ($p.title) {
    $t = ([string]$p.title).ToLower()
    $m = $wins | Where-Object { $_.title.ToLower() -like "*$t*" } | Select-Object -First 1
    if ($m) { return [IntPtr][long]$m.hwndNum }
  }
  if (-not $p.hwnd -and -not $p.pid -and -not $p.processName -and -not $p.title) {
    return [FlashWin]::GetForegroundWindow()
  }
  return [IntPtr]::Zero
}

function Handle-Mouse($p) {
  $dur = if ($null -ne $p.durationMs) { [int]$p.durationMs } else { 120 }
  switch ([string]$p.action) {
    "position" {
      $pt = New-Object FlashWin+POINT
      [FlashWin]::GetCursorPos([ref]$pt) | Out-Null
      return @{ x = $pt.X; y = $pt.Y }
    }
    "screen_size" {
      return @{ width = [FlashWin]::GetSystemMetrics(0); height = [FlashWin]::GetSystemMetrics(1) }
    }
    "move" {
      [FlashWin]::SmoothMove([int]$p.x, [int]$p.y, $dur)
      return @{ x = [int]$p.x; y = [int]$p.y; moved = $true }
    }
    { $_ -in "click","dblclick","right_click" } {
      if ($null -ne $p.x -and $null -ne $p.y) { [FlashWin]::SmoothMove([int]$p.x, [int]$p.y, $dur) }
      $down = if ($p.action -eq "right_click") { [uint32]0x0008 } else { [uint32]0x0002 }
      $up = if ($p.action -eq "right_click") { [uint32]0x0010 } else { [uint32]0x0004 }
      $cnt = if ($p.action -eq "dblclick") { 2 } else { 1 }
      for ($i = 0; $i -lt $cnt; $i++) {
        [FlashWin]::mouse_event($down, 0, 0, 0, [UIntPtr]::Zero)
        Start-Sleep -Milliseconds 15
        [FlashWin]::mouse_event($up, 0, 0, 0, [UIntPtr]::Zero)
        if ($cnt -gt 1) { Start-Sleep -Milliseconds 35 }
      }
      $pt = New-Object FlashWin+POINT
      [FlashWin]::GetCursorPos([ref]$pt) | Out-Null
      return @{ action = [string]$p.action; x = $pt.X; y = $pt.Y; clicked = $true }
    }
    "drag" {
      [FlashWin]::SmoothMove([int]$p.x, [int]$p.y, [Math]::Min($dur, 120))
      [FlashWin]::mouse_event(0x0002, 0, 0, 0, [UIntPtr]::Zero)
      Start-Sleep -Milliseconds 25
      [FlashWin]::SmoothMove([int]$p.toX, [int]$p.toY, [Math]::Max(80, $dur))
      [FlashWin]::mouse_event(0x0004, 0, 0, 0, [UIntPtr]::Zero)
      return @{ from = @{ x = [int]$p.x; y = [int]$p.y }; to = @{ x = [int]$p.toX; y = [int]$p.toY }; dragged = $true }
    }
    "scroll" {
      if ($null -ne $p.x -and $null -ne $p.y) { [FlashWin]::SmoothMove([int]$p.x, [int]$p.y, [Math]::Min($dur, 100)) }
      $delta = if ($null -ne $p.delta) { [int]$p.delta } else { -360 }
      [FlashWin]::mouse_event(0x0800, 0, 0, $delta, [UIntPtr]::Zero)
      return @{ scrolled = $true; delta = $delta }
    }
  }
  throw "Unsupported mouse action: $($p.action)"
}

function Handle-Keyboard($p) {
  $delayMs = if ($null -ne $p.delayMs) { [int]$p.delayMs } else { 0 }
  $repeat = if ($null -ne $p.repeat) { [int]$p.repeat } else { 1 }
  switch ([string]$p.action) {
    { $_ -in "type","clear_and_type" } {
      if ($p.action -eq "clear_and_type") {
        [FlashWin]::PressChord([uint16[]]@(0x11), 0x41)
        Start-Sleep -Milliseconds 20
        [FlashWin]::TapVk(0x08, 1)
        Start-Sleep -Milliseconds 20
      }
      $txt = [string]($p.text)
      if ($txt.Length -gt 0) { [FlashWin]::TypeUnicode($txt, $delayMs) }
      if ($p.submit) { Start-Sleep -Milliseconds 15; [FlashWin]::TapVk(0x0D, 1) }
      return @{ action = [string]$p.action; chars = $txt.Length; delayMs = $delayMs; submit = [bool]$p.submit; typed = $true }
    }
    { $_ -in "press","hotkey" } {
      $vk = [uint16]$p.vk
      $mods = @()
      if ($p.mods) { foreach ($m in $p.mods) { $mods += [uint16]$m } }
      if ($mods.Count -gt 0) {
        for ($i = 0; $i -lt $repeat; $i++) {
          [FlashWin]::PressChord([uint16[]]$mods, $vk)
          if ($repeat -gt 1) { Start-Sleep -Milliseconds 15 }
        }
      } else {
        [FlashWin]::TapVk($vk, $repeat)
      }
      return @{ action = [string]$p.action; key = [string]$p.key; repeat = $repeat; pressed = $true }
    }
  }
  throw "Unsupported keyboard action: $($p.action)"
}

function Handle-Window($p) {
  $act = [string]$p.action
  if ($act -eq "list") { return @{ windows = @(Get-OpenWindowsList) } }
  if ($act -eq "foreground") {
    $fg = [FlashWin]::GetForegroundWindow()
    $m = Get-OpenWindowsList | Where-Object { $_.hwndNum -eq $fg.ToInt64() } | Select-Object -First 1
    return @{ window = $m }
  }
  $h = Resolve-TargetWindow $p
  if ($h -eq [IntPtr]::Zero) { throw "Target window not found" }
  switch ($act) {
    "focus" {
      $focused = [FlashWin]::ForceFocus($h)
      $m = Get-OpenWindowsList | Where-Object { $_.hwndNum -eq $h.ToInt64() } | Select-Object -First 1
      return @{ ok = $focused; focused = $focused; window = $m }
    }
    "maximize" { [FlashWin]::ShowWindow($h, 3) | Out-Null; return @{ ok = $true; maximized = $true } }
    "minimize" { [FlashWin]::ShowWindow($h, 6) | Out-Null; return @{ ok = $true; minimized = $true } }
    "restore"  { [FlashWin]::ShowWindow($h, 9) | Out-Null; return @{ ok = $true; restored = $true } }
    "move_resize" {
      $r = New-Object FlashWin+RECT
      [FlashWin]::GetWindowRect($h, [ref]$r) | Out-Null
      $x = if ($null -ne $p.x) { [int]$p.x } else { $r.L }
      $y = if ($null -ne $p.y) { [int]$p.y } else { $r.T }
      $w = if ($null -ne $p.width) { [int]$p.width } else { $r.R - $r.L }
      $ht = if ($null -ne $p.height) { [int]$p.height } else { $r.B - $r.T }
      [FlashWin]::MoveWindow($h, $x, $y, $w, $ht, $true) | Out-Null
      return @{ ok = $true; rect = @{ x = $x; y = $y; w = $w; h = $ht } }
    }
    "close" { [FlashWin]::PostMessage($h, 0x0010, [IntPtr]::Zero, [IntPtr]::Zero) | Out-Null; return @{ ok = $true; closed = $true } }
    "topmost" {
      $after = if ($p.topmost) { [IntPtr](-1) } else { [IntPtr](-2) }
      [FlashWin]::SetWindowPos($h, $after, 0, 0, 0, 0, 0x0003) | Out-Null
      return @{ ok = $true; topmost = [bool]$p.topmost }
    }
    "move_to_monitor" {
      $screens = [System.Windows.Forms.Screen]::AllScreens
      $idx = [int]$p.monitorIndex
      if ($idx -lt 0 -or $idx -ge $screens.Length) { $idx = 0 }
      $area = $screens[$idx].WorkingArea
      $r = New-Object FlashWin+RECT
      [FlashWin]::GetWindowRect($h, [ref]$r) | Out-Null
      $w = [Math]::Min($area.Width, [Math]::Max(300, $r.R - $r.L))
      $ht = [Math]::Min($area.Height, [Math]::Max(200, $r.B - $r.T))
      [FlashWin]::ShowWindow($h, 9) | Out-Null
      [FlashWin]::MoveWindow($h, $area.X, $area.Y, $w, $ht, $true) | Out-Null
      return @{ ok = $true; monitorIndex = $idx; rect = @{ x = $area.X; y = $area.Y; w = $w; h = $ht } }
    }
    "snap" {
      $screens = [System.Windows.Forms.Screen]::AllScreens
      $sc = if ($null -ne $p.monitorIndex -and [int]$p.monitorIndex -ge 0 -and [int]$p.monitorIndex -lt $screens.Length) {
        $screens[[int]$p.monitorIndex]
      } else {
        [System.Windows.Forms.Screen]::FromHandle($h)
      }
      $a = $sc.WorkingArea
      $hw = [int]($a.Width / 2); $hh = [int]($a.Height / 2)
      $x = $a.X; $y = $a.Y; $w = $a.Width; $ht = $a.Height
      switch ([string]$p.snap) {
        "left"         { $w = $hw }
        "right"        { $x = $a.X + $hw; $w = $hw }
        "top"          { $ht = $hh }
        "bottom"       { $y = $a.Y + $hh; $ht = $hh }
        "top_left"     { $w = $hw; $ht = $hh }
        "top_right"    { $x = $a.X + $hw; $w = $hw; $ht = $hh }
        "bottom_left"  { $y = $a.Y + $hh; $w = $hw; $ht = $hh }
        "bottom_right" { $x = $a.X + $hw; $y = $a.Y + $hh; $w = $hw; $ht = $hh }
        "center"       { $w = [int]($a.Width * 0.78); $ht = [int]($a.Height * 0.82); $x = $a.X + [int](($a.Width - $w) / 2); $y = $a.Y + [int](($a.Height - $ht) / 2) }
      }
      [FlashWin]::ShowWindow($h, 9) | Out-Null
      [FlashWin]::MoveWindow($h, $x, $y, $w, $ht, $true) | Out-Null
      return @{ ok = $true; snap = [string]$p.snap; rect = @{ x = $x; y = $y; w = $w; h = $ht } }
    }
  }
  throw "Unsupported window action: $act"
}

function Handle-Screen($p) {
  $screens = [System.Windows.Forms.Screen]::AllScreens
  if ([string]$p.action -eq "monitors") {
    $list = @()
    for ($i = 0; $i -lt $screens.Length; $i++) {
      $sc = $screens[$i]
      $list += @{ index = $i; primary = $sc.Primary; device = $sc.DeviceName; x = $sc.Bounds.X; y = $sc.Bounds.Y; width = $sc.Bounds.Width; height = $sc.Bounds.Height }
    }
    return @{ monitors = $list }
  }
  $x = 0; $y = 0; $w = 0; $h = 0
  if ($p.hwnd -or $p.windowTitle -or $p.processName) {
    $hw = Resolve-TargetWindow @{ hwnd = $p.hwnd; title = $p.windowTitle; processName = $p.processName }
    if ($hw -eq [IntPtr]::Zero) { throw "Target window not found for screen capture" }
    $r = New-Object FlashWin+RECT
    [FlashWin]::GetWindowRect($hw, [ref]$r) | Out-Null
    $x = $r.L; $y = $r.T; $w = $r.R - $r.L; $h = $r.B - $r.T
  } elseif ($null -ne $p.width -and $null -ne $p.height) {
    $x = [int]$p.x; $y = [int]$p.y; $w = [int]$p.width; $h = [int]$p.height
  } elseif ($null -ne $p.monitorIndex -and [int]$p.monitorIndex -eq -1) {
    $vs = [System.Windows.Forms.SystemInformation]::VirtualScreen
    $x = $vs.X; $y = $vs.Y; $w = $vs.Width; $h = $vs.Height
  } else {
    $idx = if ($null -ne $p.monitorIndex) { [int]$p.monitorIndex } else { 0 }
    if ($idx -lt 0 -or $idx -ge $screens.Length) { $idx = 0 }
    $sc = if ($null -eq $p.monitorIndex) { [System.Windows.Forms.Screen]::PrimaryScreen } else { $screens[$idx] }
    $x = $sc.Bounds.X; $y = $sc.Bounds.Y; $w = $sc.Bounds.Width; $h = $sc.Bounds.Height
  }
  if ($w -le 0 -or $h -le 0) { throw "Invalid capture region: \${w}x\${h}" }
  $fmt = if ($p.format -eq "png") { "png" } else { "jpeg" }
  $q = if ($null -ne $p.quality) { [int]$p.quality } else { 72 }
  $mw = if ($null -ne $p.maxWidth) { [int]$p.maxWidth } else { 0 }
  $outW = 0; $outH = 0
  $b64 = [FlashWin]::CaptureRegionBase64($x, $y, $w, $h, $fmt, $q, $mw, [ref]$outW, [ref]$outH)
  return @{
    mimeType = if ($fmt -eq "png") { "image/png" } else { "image/jpeg" }
    base64 = $b64
    originX = $x; originY = $y
    sourceWidth = $w; sourceHeight = $h
    width = $outW; height = $outH
    scaleX = [Math]::Round([double]$w / [Math]::Max(1, $outW), 4)
    scaleY = [Math]::Round([double]$h / [Math]::Max(1, $outH), 4)
  }
}

function Find-UiaElementByRuntimeId($root, $rtIdCsv) {
  $cond = [System.Windows.Automation.Condition]::TrueCondition
  $all = $root.FindAll([System.Windows.Automation.TreeScope]::Descendants, $cond)
  foreach ($el in $all) {
    try {
      $rid = ($el.GetRuntimeId() -join ",")
      if ($rid -eq $rtIdCsv) { return $el }
    } catch {}
  }
  return $null
}

function Handle-Uia($p) {
  $h = Resolve-TargetWindow @{ hwnd = $p.hwnd; title = $p.windowTitle; processName = $p.processName }
  if ($h -eq [IntPtr]::Zero) { throw "Target window not found for UI Automation" }
  $root = [System.Windows.Automation.AutomationElement]::FromHandle($h)
  $act = [string]$p.action
  $maxNodes = if ($null -ne $p.maxNodes) { [Math]::Min(400, [Math]::Max(10, [int]$p.maxNodes)) } else { 120 }
  $maxDepth = if ($null -ne $p.maxDepth) { [Math]::Min(10, [Math]::Max(1, [int]$p.maxDepth)) } else { 4 }

  if ($act -eq "tree" -or $act -eq "find") {
    $nodes = New-Object System.Collections.ArrayList
    $qName = if ($p.name) { ([string]$p.name).ToLower() } else { "" }
    $qType = if ($p.controlType) { ([string]$p.controlType).ToLower() } else { "" }
    $walker = [System.Windows.Automation.TreeWalker]::ControlViewWalker
    $stack = New-Object System.Collections.Stack
    $stack.Push(@{ el = $root; depth = 0 })
    while ($stack.Count -gt 0 -and $nodes.Count -lt $maxNodes) {
      $cur = $stack.Pop()
      $el = $cur.el; $d = [int]$cur.depth
      if ($d -gt 0) {
        try {
          $ct = $el.Current.ControlType.ProgrammaticName.Replace("ControlType.", "")
          $nm = $el.Current.Name
          $rect = $el.Current.BoundingRectangle
          $match = $true
          if ($qName -and (-not $nm -or -not $nm.ToLower().Contains($qName))) { $match = $false }
          if ($qType -and $ct.ToLower() -ne $qType) { $match = $false }
          if ($match -and ($nm -or $ct -in "Edit","Button","ComboBox","CheckBox","Document")) {
            [void]$nodes.Add(@{
              runtimeId = ($el.GetRuntimeId() -join ",")
              controlType = $ct
              name = if ($nm) { $nm.Substring(0, [Math]::Min(120, $nm.Length)) } else { "" }
              rect = @{ x = [int][Math]::Round($rect.X); y = [int][Math]::Round($rect.Y); w = [int][Math]::Round($rect.Width); h = [int][Math]::Round($rect.Height) }
              enabled = $el.Current.IsEnabled
            })
          }
        } catch {}
      }
      if ($d -lt $maxDepth) {
        try {
          $child = $walker.GetFirstChild($el)
          $children = @()
          while ($null -ne $child) {
            $children += $child
            $child = $walker.GetNextSibling($child)
          }
          for ($i = $children.Count - 1; $i -ge 0; $i--) {
            $stack.Push(@{ el = $children[$i]; depth = ($d + 1) })
          }
        } catch {}
      }
    }
    return @{ hwnd = ("0x{0:X}" -f $h.ToInt64()); windowTitle = $root.Current.Name; nodes = @($nodes) }
  }

  $target = $null
  if ($p.runtimeId) {
    $target = Find-UiaElementByRuntimeId $root ([string]$p.runtimeId)
  } elseif ($p.name) {
    $res = Handle-Uia @{ hwnd = ("0x{0:X}" -f $h.ToInt64()); action = "find"; name = $p.name; controlType = $p.controlType; maxDepth = 6; maxNodes = 40 }
    if ($res.nodes.Count -gt 0) {
      $target = Find-UiaElementByRuntimeId $root $res.nodes[0].runtimeId
    }
  }
  if ($null -eq $target) { throw "UI Automation element not found" }

  if ($act -eq "invoke") {
    $invObj = $null
    if ($target.TryGetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern, [ref]$invObj)) {
      $invObj.Invoke()
      return @{ ok = $true; method = "InvokePattern"; name = $target.Current.Name }
    }
    $selObj = $null
    if ($target.TryGetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern, [ref]$selObj)) {
      $selObj.Select()
      return @{ ok = $true; method = "SelectionItemPattern"; name = $target.Current.Name }
    }
    $rect = $target.Current.BoundingRectangle
    $cx = [int][Math]::Round($rect.X + $rect.Width / 2)
    $cy = [int][Math]::Round($rect.Y + $rect.Height / 2)
    [FlashWin]::ForceFocus($h) | Out-Null
    [FlashWin]::SmoothMove($cx, $cy, 100)
    [FlashWin]::mouse_event(0x0002, 0, 0, 0, [UIntPtr]::Zero)
    Start-Sleep -Milliseconds 15
    [FlashWin]::mouse_event(0x0004, 0, 0, 0, [UIntPtr]::Zero)
    return @{ ok = $true; method = "MouseClick"; x = $cx; y = $cy; name = $target.Current.Name }
  }

  if ($act -eq "set_value") {
    $valObj = $null
    if ($target.TryGetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern, [ref]$valObj)) {
      $valObj.SetValue([string]$p.value)
      return @{ ok = $true; method = "ValuePattern"; name = $target.Current.Name }
    }
    [FlashWin]::ForceFocus($h) | Out-Null
    $rect = $target.Current.BoundingRectangle
    $cx = [int][Math]::Round($rect.X + $rect.Width / 2)
    $cy = [int][Math]::Round($rect.Y + $rect.Height / 2)
    [FlashWin]::SmoothMove($cx, $cy, 80)
    [FlashWin]::mouse_event(0x0002, 0, 0, 0, [UIntPtr]::Zero); Start-Sleep -Milliseconds 10; [FlashWin]::mouse_event(0x0004, 0, 0, 0, [UIntPtr]::Zero)
    [FlashWin]::PressChord([uint16[]]@(0x11), 0x41); Start-Sleep -Milliseconds 15; [FlashWin]::TapVk(0x08, 1); Start-Sleep -Milliseconds 15
    [FlashWin]::TypeUnicode([string]$p.value, 0)
    return @{ ok = $true; method = "SendInput"; name = $target.Current.Name }
  }
  throw "Unsupported UIA action: $act"
}

function Handle-Ocr($p) {
  Add-Type -AssemblyName System.Runtime.WindowsRuntime
  [Windows.Media.Ocr.OcrEngine, Windows.Foundation, ContentType = WindowsRuntime] | Out-Null
  [Windows.Graphics.Imaging.BitmapDecoder, Windows.Foundation, ContentType = WindowsRuntime] | Out-Null
  [Windows.Storage.Streams.InMemoryRandomAccessStream, Windows.Foundation, ContentType = WindowsRuntime] | Out-Null
  $asTaskMethod = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
    $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation\`1'
  })[0]
  $awaitOp = {
    param($op, $resultType)
    $netTask = $asTaskMethod.MakeGenericMethod($resultType).Invoke($null, @($op))
    $netTask.Wait(-1) | Out-Null
    return $netTask.Result
  }

  $originX = 0; $originY = 0; $scaleX = 1.0; $scaleY = 1.0
  $pngBytes = $null
  if ($p.imageBase64) {
    $pngBytes = [System.Convert]::FromBase64String([string]$p.imageBase64)
  } else {
    $cap = Handle-Screen @{
      action = "capture"
      monitorIndex = $p.monitorIndex
      hwnd = $p.hwnd
      windowTitle = $p.windowTitle
      processName = $p.processName
      x = $p.x; y = $p.y; width = $p.width; height = $p.height
      format = "png"
    }
    $pngBytes = [System.Convert]::FromBase64String([string]$cap.base64)
    $originX = [int]$cap.originX; $originY = [int]$cap.originY
    $scaleX = [double]$cap.scaleX; $scaleY = [double]$cap.scaleY
  }

  $mem = New-Object System.IO.MemoryStream (,$pngBytes)
  $ras = [System.IO.WindowsRuntimeStreamExtensions]::AsRandomAccessStream($mem)
  try {
    $dec = & $awaitOp ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($ras)) ([Windows.Graphics.Imaging.BitmapDecoder])
    $sb = & $awaitOp ($dec.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
    $engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages()
    if ($null -eq $engine) {
      $lang = New-Object Windows.Globalization.Language("en-US")
      $engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromLanguage($lang)
    }
    if ($null -eq $engine) { throw "Windows OCR engine unavailable (no language pack installed)" }
    $ocrRes = & $awaitOp ($engine.RecognizeAsync($sb)) ([Windows.Media.Ocr.OcrResult])
    $lines = New-Object System.Collections.ArrayList
    foreach ($ln in $ocrRes.Lines) {
      $words = @()
      $minX = [double]::MaxValue; $minY = [double]::MaxValue; $maxX = 0.0; $maxY = 0.0
      foreach ($wd in $ln.Words) {
        $br = $wd.BoundingRect
        $wx = [int][Math]::Round($originX + $br.X * $scaleX)
        $wy = [int][Math]::Round($originY + $br.Y * $scaleY)
        $ww = [int][Math]::Round($br.Width * $scaleX)
        $wh = [int][Math]::Round($br.Height * $scaleY)
        if ($br.X -lt $minX) { $minX = $br.X }
        if ($br.Y -lt $minY) { $minY = $br.Y }
        if (($br.X + $br.Width) -gt $maxX) { $maxX = $br.X + $br.Width }
        if (($br.Y + $br.Height) -gt $maxY) { $maxY = $br.Y + $br.Height }
        $words += @{ text = $wd.Text; rect = @{ x = $wx; y = $wy; w = $ww; h = $wh } }
      }
      $lr = if ($words.Count -gt 0) {
        @{
          x = [int][Math]::Round($originX + $minX * $scaleX)
          y = [int][Math]::Round($originY + $minY * $scaleY)
          w = [int][Math]::Round(($maxX - $minX) * $scaleX)
          h = [int][Math]::Round(($maxY - $minY) * $scaleY)
        }
      } else { @{ x = $originX; y = $originY; w = 0; h = 0 } }
      [void]$lines.Add(@{ text = $ln.Text; rect = $lr; words = $words })
    }
    return @{ ok = $true; text = $ocrRes.Text; lineCount = $lines.Count; lines = $lines.ToArray() }
  } finally {
    $ras.Dispose()
    $mem.Dispose()
  }
}

function Handle-Clipboard($p) {
  switch ([string]$p.action) {
    "get_text" { return @{ ok = $true; text = [System.Windows.Forms.Clipboard]::GetText() } }
    "set_text" {
      $txt = [string]$p.text
      if ($txt.Length -eq 0) { [System.Windows.Forms.Clipboard]::Clear() }
      else { [System.Windows.Forms.Clipboard]::SetText($txt) }
      return @{ ok = $true; chars = $txt.Length }
    }
    "get_html" { return @{ ok = $true; html = [System.Windows.Forms.Clipboard]::GetText([System.Windows.Forms.TextDataFormat]::Html) } }
    "has_image" { return @{ ok = $true; hasImage = [System.Windows.Forms.Clipboard]::ContainsImage() } }
    "clear" { [System.Windows.Forms.Clipboard]::Clear(); return @{ ok = $true; cleared = $true } }
  }
  throw "Unsupported clipboard action: $($p.action)"
}

function Handle-App($p) {
  $act = [string]$p.action
  if ($act -eq "list") {
    $q = if ($p.query) { ([string]$p.query).ToLower() } else { "" }
    $apps = Get-StartApps | Where-Object { -not $q -or $_.Name.ToLower().Contains($q) -or $_.AppID.ToLower().Contains($q) } | Sort-Object Name | Select-Object -First 80
    $arr = @($apps | ForEach-Object { @{ name = $_.Name; appId = $_.AppID } })
    return @{ ok = $true; apps = $arr }
  }
  if ($act -eq "launch") {
    $appId = [string]$p.appId
    $name = [string]$p.name
    if (-not $appId -and $name) {
      $q = $name.ToLower()
      $match = Get-StartApps | Where-Object { $_.Name.ToLower() -eq $q } | Select-Object -First 1
      if (-not $match) { $match = Get-StartApps | Where-Object { $_.Name.ToLower().Contains($q) } | Select-Object -First 1 }
      if ($match) { $appId = $match.AppID; $name = $match.Name }
    }
    if (-not $appId) { throw "App not found: $name" }
    Start-Process "explorer.exe" -ArgumentList ("shell:AppsFolder\\" + $appId) | Out-Null
    return @{ ok = $true; launched = $true; name = $name; appId = $appId }
  }
  throw "Unsupported app action: $act"
}

function Handle-Notify($p) {
  $title = if ($p.title) { [string]$p.title } else { "FLASH MCP" }
  $msg = if ($p.message) { [string]$p.message } else { "Task complete" }
  if ($p.speak) {
    try {
      Add-Type -AssemblyName System.Speech
      $synth = New-Object System.Speech.Synthesis.SpeechSynthesizer
      $synth.SpeakAsync($msg) | Out-Null
    } catch {}
  }
  $n = New-Object System.Windows.Forms.NotifyIcon
  $n.Icon = [System.Drawing.SystemIcons]::Information
  $n.BalloonTipTitle = $title
  $n.BalloonTipText = $msg
  $n.Visible = $true
  $n.ShowBalloonTip([Math]::Max(1500, [Math]::Min(10000, [int](if ($p.durationMs) { $p.durationMs } else { 4000 }))))
  Start-Sleep -Milliseconds 150
  $n.Dispose()
  return @{ ok = $true; notified = $true; spoken = [bool]$p.speak; title = $title }
}

[Console]::Out.WriteLine("__FLASH_READY__")
[Console]::Out.Flush()
while (($line = [Console]::In.ReadLine()) -ne $null) {
  if ($line -eq "__EXIT__") { break }
  $parts = $line -split "\\t", 3
  $id = $parts[0]
  $op = if ($parts.Length -gt 1) { $parts[1] } else { "" }
  $b64 = if ($parts.Length -gt 2) { $parts[2] } else { "" }
  try {
    $json = if ($b64) { [System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String($b64)) } else { "{}" }
    $payload = ConvertFrom-Json -InputObject $json
    $res = switch ($op) {
      "ping"         { @{ ok = $true; dpiAware = $true; version = "2.1.0" } }
      "mouse"        { Handle-Mouse $payload }
      "keyboard"     { Handle-Keyboard $payload }
      "window"       { Handle-Window $payload }
      "screen"       { Handle-Screen $payload }
      "uia"          { Handle-Uia $payload }
      "ocr"          { Handle-Ocr $payload }
      "clipboard"    { Handle-Clipboard $payload }
      "app"          { Handle-App $payload }
      "notify"       { Handle-Notify $payload }
      "release_keys" { [FlashWin]::ReleaseAllModifiers(); @{ ok = $true; released = $true } }
      "dpapi"        {
        if ($payload.action -eq "protect") { @{ dataB64 = [FlashWin]::ProtectDpapi([string]$payload.dataB64, [string]$payload.entropyB64) } }
        elseif ($payload.action -eq "unprotect") { @{ dataB64 = [FlashWin]::UnprotectDpapi([string]$payload.dataB64, [string]$payload.entropyB64) } }
        else { throw "Unsupported dpapi action: $($payload.action)" }
      }
      default    { throw "Disallowed op: $op" }
    }
    $outJson = ConvertTo-Json -InputObject $res -Compress -Depth 6
    $outB64 = [System.Convert]::ToBase64String([System.Text.Encoding]::UTF8.GetBytes($outJson))
    [Console]::Out.WriteLine("$id\`tOK\`t$outB64")
  } catch {
    $errJson = ConvertTo-Json -InputObject @{ error = $_.Exception.Message } -Compress
    $errB64 = [System.Convert]::ToBase64String([System.Text.Encoding]::UTF8.GetBytes($errJson))
    [Console]::Out.WriteLine("$id\`tERR\`t$errB64")
  }
  [Console]::Out.Flush()
}
`;

interface PendingReq {
  resolve: (val: Record<string, unknown>) => void;
  reject: (err: Error) => void;
  timer: NodeJS.Timeout;
}

class WinHelperDaemon {
  private proc: ChildProcessWithoutNullStreams | null = null;
  private readyPromise: Promise<void> | null = null;
  private nextId = 1;
  private pending = new Map<string, PendingReq>();
  private queue: Promise<void> = Promise.resolve();
  private buf = '';

  private ensureStarted(): Promise<void> {
    if (process.platform !== 'win32') {
      throw new FlashError('ACTION_FAILED', 'Native Windows desktop control currently supports Windows (win32) only.');
    }
    if (this.proc && !this.proc.killed && this.readyPromise) return this.readyPromise;

    this.buf = '';
    const scriptDir = path.join(os.homedir(), '.flash-mcp');
    const scriptPath = path.join(scriptDir, 'win-helper-v2.1.ps1');
    fs.mkdirSync(scriptDir, { recursive: true });
    if (!fs.existsSync(scriptPath) || fs.readFileSync(scriptPath, 'utf8') !== BOOTSTRAP_SCRIPT) {
      fs.writeFileSync(scriptPath, BOOTSTRAP_SCRIPT, 'utf8');
    }
    const proc = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', scriptPath], {
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    this.proc = proc;

    this.readyPromise = new Promise<void>((resolve, reject) => {
      let ready = false;
      const failTimer = setTimeout(() => {
        if (!ready) {
          this.killDaemon();
          reject(new FlashError('ACTION_FAILED', 'Timed out initializing WinHelper v2 daemon'));
        }
      }, 15000);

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
          const payloadStr = payloadB64 ? Buffer.from(payloadB64, 'base64').toString('utf8') : '{}';
          const p = this.pending.get(id);
          if (!p) continue;
          this.pending.delete(id);
          clearTimeout(p.timer);
          if (this.pending.size === 0) {
            (proc.stdout as { unref?: () => void }).unref?.();
          }
          try {
            const parsed = JSON.parse(payloadStr) as Record<string, unknown>;
            if (status === 'OK') p.resolve(parsed);
            else p.reject(new FlashError('ACTION_FAILED', `WinHelper error: ${String(parsed.error ?? payloadStr)}`));
          } catch {
            p.reject(new FlashError('ACTION_FAILED', `Malformed WinHelper response: ${payloadStr.slice(0, 200)}`));
          }
        }
      });

      proc.once('exit', () => {
        if (this.proc === proc) {
          this.proc = null;
          this.readyPromise = null;
        }
        clearTimeout(failTimer);
        if (!ready) reject(new FlashError('ACTION_FAILED', 'WinHelper v2 exited before ready'));
        for (const [id, p] of this.pending) {
          clearTimeout(p.timer);
          p.reject(new FlashError('ACTION_FAILED', 'WinHelper v2 exited mid-request'));
          this.pending.delete(id);
        }
      });

      proc.unref();
      (proc.stdin as { unref?: () => void }).unref?.();
      (proc.stdout as { unref?: () => void }).unref?.();
      (proc.stderr as { unref?: () => void }).unref?.();
    });

    return this.readyPromise;
  }

  private killDaemon(): void {
    const p = this.proc;
    this.proc = null;
    this.readyPromise = null;
    if (p && !p.killed) {
      try {
        p.kill();
      } catch {
        // ignore
      }
    }
  }

  async call<T = Record<string, unknown>>(op: WinOp, payload: Record<string, unknown> = {}, timeoutMs = 15000): Promise<T> {
    const runOne = async (): Promise<T> => {
      await this.ensureStarted();
      const id = String(this.nextId++);
      const b64 = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64');
      return new Promise<T>((resolve, reject) => {
        const timer = setTimeout(() => {
          this.pending.delete(id);
          // Kill stalled daemon so future commands recover cleanly on next call
          this.killDaemon();
          reject(new FlashError('ACTION_FAILED', `WinHelper op "${op}" timed out after ${timeoutMs}ms (daemon reset)`));
        }, timeoutMs);
        this.pending.set(id, {
          resolve: resolve as (val: Record<string, unknown>) => void,
          reject,
          timer,
        });
        (this.proc?.stdout as { ref?: () => void } | undefined)?.ref?.();
        this.proc!.stdin.write(`${id}\t${op}\t${b64}\n`);
      });
    };

    const next = this.queue.then(runOne, runOne);
    this.queue = next.then(() => undefined, () => undefined);
    return next;
  }
}

export const winInputHelper = new WinHelperDaemon();
