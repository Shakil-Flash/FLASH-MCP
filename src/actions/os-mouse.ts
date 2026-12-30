import { FlashError } from '../utils/errors.js';
import { winInputHelper } from './win-helper.js';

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

/**
 * Controls the real Windows hardware mouse pointer via typed WinHelper v2 RPC
 * (`user32.dll`, Per-Monitor DPI v2, zero external npm dependencies).
 */
export async function executeOsMouse(input: OsMouseInput): Promise<Record<string, unknown>> {
  if (input.action === 'move' && (input.x === undefined || input.y === undefined)) {
    throw new FlashError('INVALID_INPUT', 'move requires `x` and `y`');
  }
  if (
    input.action === 'drag' &&
    (input.x === undefined || input.y === undefined || input.toX === undefined || input.toY === undefined)
  ) {
    throw new FlashError('INVALID_INPUT', 'drag requires `x`, `y`, `toX`, and `toY`');
  }
  return winInputHelper.call('mouse', {
    action: input.action,
    x: input.x !== undefined ? Math.round(input.x) : undefined,
    y: input.y !== undefined ? Math.round(input.y) : undefined,
    toX: input.toX !== undefined ? Math.round(input.toX) : undefined,
    toY: input.toY !== undefined ? Math.round(input.toY) : undefined,
    delta: input.delta !== undefined ? Math.round(input.delta) : undefined,
    durationMs: Math.max(0, Math.min(2000, input.durationMs ?? 120)),
  });
}
