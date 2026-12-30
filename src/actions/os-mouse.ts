import { execFile } from 'node:child_process';
import { FlashError } from '../utils/errors.js';

export type OsMouseAction = 'position' | 'screen_size' | 'move' | 'click' | 'dblclick' | 'right_click' | 'drag' | 'scroll';

export interface OsMouseInput {
  action: OsMouseAction;
  x?: number;
  y?: number;
  toX?: number;
  toY?: number;
  delta?: number;
  steps?: number;
  durationMs?: number;
}

export interface OsMousePoint {
  x: number;
  y: number;
}

/**
 * Generates eased cubic interpolation coordinates between two points so OS
 * mouse movement looks smooth and natural.
 */
export function interpolateMousePath(
  from: OsMousePoint,
  to: OsMousePoint,
  steps = 18,
): OsMousePoint[] {
  const n = Math.max(1, Math.min(120, Math.round(steps)));
  const pts: OsMousePoint[] = [];
  for (let i = 1; i <= n; i++) {
    const t = i / n;
    const ease = t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2;
    pts.push({
      x: Math.round(from.x + (to.x - from.x) * ease),
      y: Math.round(from.y + (to.y - from.y) * ease),
    });
  }
  return pts;
}

const WIN32_ADD_TYPE = `
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public static class FlashMouse {
  [StructLayout(LayoutKind.Sequential)]
  public struct POINT { public int X; public int Y; }
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int X, int Y);
  [DllImport("user32.dll")] public static extern bool GetCursorPos(out POINT lpPoint);
  [DllImport("user32.dll")] public static extern void mouse_event(uint dwFlags, int dx, int dy, int dwData, UIntPtr dwExtraInfo);
  [DllImport("user32.dll")] public static extern int GetSystemMetrics(int nIndex);
}
"@
`;

function runPowerShell(script: string, timeoutMs = 10000): Promise<string> {
  if (process.platform !== 'win32') {
    throw new FlashError('ACTION_FAILED', 'Real OS mouse control currently supports Windows (win32) only.', {
      hint: 'Use flash_act with visualCursor=true for cross-platform in-page mouse actions.',
    });
  }
  return new Promise((resolve, reject) => {
    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', script],
      { timeout: timeoutMs, windowsHide: true },
      (err, stdout, stderr) => {
        if (err) {
          reject(new FlashError('ACTION_FAILED', `OS mouse command failed: ${stderr?.trim() || err.message}`));
          return;
        }
        resolve(stdout.trim());
      },
    );
  });
}

function buildMoveSnippet(tx: number, ty: number, durationMs: number): string {
  const steps = Math.max(1, Math.min(80, Math.round(durationMs / 12)));
  const sleepMs = Math.max(4, Math.min(30, Math.round(durationMs / steps)));
  return `
$pt = New-Object FlashMouse+POINT
[FlashMouse]::GetCursorPos([ref]$pt) | Out-Null
$sx = $pt.X; $sy = $pt.Y; $tx = ${Math.round(tx)}; $ty = ${Math.round(ty)}; $n = ${steps}
for ($i = 1; $i -le $n; $i++) {
  $t = $i / $n
  if ($t -lt 0.5) { $e = 2 * $t * $t } else { $e = 1 - [math]::Pow(-2 * $t + 2, 2) / 2 }
  $nx = [int][math]::Round($sx + ($tx - $sx) * $e)
  $ny = [int][math]::Round($sy + ($ty - $sy) * $e)
  [FlashMouse]::SetCursorPos($nx, $ny) | Out-Null
  Start-Sleep -Milliseconds ${sleepMs}
}
`;
}

/**
 * Controls the real Windows hardware mouse pointer via native `user32.dll`
 * (zero external npm dependencies). Always gated behind `security.allowDesktopControl`.
 */
export async function executeOsMouse(input: OsMouseInput): Promise<Record<string, unknown>> {
  const dur = Math.max(0, Math.min(2000, input.durationMs ?? 240));

  switch (input.action) {
    case 'position': {
      const out = await runPowerShell(`${WIN32_ADD_TYPE}
$pt = New-Object FlashMouse+POINT
[FlashMouse]::GetCursorPos([ref]$pt) | Out-Null
Write-Output "$($pt.X),$($pt.Y)"`);
      const [x, y] = out.split(',').map(Number);
      return { x, y };
    }

    case 'screen_size': {
      const out = await runPowerShell(`${WIN32_ADD_TYPE}
$w = [FlashMouse]::GetSystemMetrics(0)
$h = [FlashMouse]::GetSystemMetrics(1)
Write-Output "$w,$h"`);
      const [width, height] = out.split(',').map(Number);
      return { width, height };
    }

    case 'move': {
      if (input.x === undefined || input.y === undefined) {
        throw new FlashError('INVALID_INPUT', 'move requires `x` and `y`');
      }
      await runPowerShell(`${WIN32_ADD_TYPE}${buildMoveSnippet(input.x, input.y, dur)}`);
      return { x: Math.round(input.x), y: Math.round(input.y), moved: true };
    }

    case 'click':
    case 'dblclick':
    case 'right_click': {
      const moveCode =
        input.x !== undefined && input.y !== undefined ? buildMoveSnippet(input.x, input.y, dur) : '';
      const down = input.action === 'right_click' ? '0x0008' : '0x0002';
      const up = input.action === 'right_click' ? '0x0010' : '0x0004';
      const count = input.action === 'dblclick' ? 2 : 1;
      const clicks = Array.from(
        { length: count },
        () =>
          `[FlashMouse]::mouse_event(${down}, 0, 0, 0, [UIntPtr]::Zero); Start-Sleep -Milliseconds 25; [FlashMouse]::mouse_event(${up}, 0, 0, 0, [UIntPtr]::Zero);`,
      ).join('\nStart-Sleep -Milliseconds 60;\n');
      const out = await runPowerShell(`${WIN32_ADD_TYPE}${moveCode}\n${clicks}\n$pt = New-Object FlashMouse+POINT; [FlashMouse]::GetCursorPos([ref]$pt) | Out-Null; Write-Output "$($pt.X),$($pt.Y)"`);
      const [x, y] = out.split(',').map(Number);
      return { action: input.action, x, y, clicked: true };
    }

    case 'drag': {
      if (input.x === undefined || input.y === undefined || input.toX === undefined || input.toY === undefined) {
        throw new FlashError('INVALID_INPUT', 'drag requires `x`, `y`, `toX`, and `toY`');
      }
      await runPowerShell(`${WIN32_ADD_TYPE}
${buildMoveSnippet(input.x, input.y, Math.min(dur, 180))}
[FlashMouse]::mouse_event(0x0002, 0, 0, 0, [UIntPtr]::Zero)
Start-Sleep -Milliseconds 40
${buildMoveSnippet(input.toX, input.toY, Math.max(120, dur))}
[FlashMouse]::mouse_event(0x0004, 0, 0, 0, [UIntPtr]::Zero)
`);
      return { from: { x: input.x, y: input.y }, to: { x: input.toX, y: input.toY }, dragged: true };
    }

    case 'scroll': {
      const moveCode =
        input.x !== undefined && input.y !== undefined ? buildMoveSnippet(input.x, input.y, Math.min(dur, 160)) : '';
      const delta = Math.round(input.delta ?? -360); // negative = scroll down
      await runPowerShell(`${WIN32_ADD_TYPE}${moveCode}
[FlashMouse]::mouse_event(0x0800, 0, 0, ${delta}, [UIntPtr]::Zero)
`);
      return { scrolled: true, delta };
    }
  }
}
