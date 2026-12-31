import { winInputHelper } from './win-helper.js';

export type OsWindowAction =
  | 'list'
  | 'foreground'
  | 'focus'
  | 'maximize'
  | 'minimize'
  | 'restore'
  | 'move_resize'
  | 'snap'
  | 'move_to_monitor'
  | 'topmost'
  | 'close';

export type OsWindowSnap =
  | 'left'
  | 'right'
  | 'top'
  | 'bottom'
  | 'top_left'
  | 'top_right'
  | 'bottom_left'
  | 'bottom_right'
  | 'center';

export interface OsWindowInfo {
  hwnd: string;
  pid: number;
  processName: string;
  title: string;
  rect: { x: number; y: number; w: number; h: number };
  minimized: boolean;
  maximized: boolean;
  foreground: boolean;
}

export interface OsWindowInput {
  action: OsWindowAction;
  hwnd?: string;
  pid?: number;
  processName?: string;
  title?: string;
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  snap?: OsWindowSnap;
  monitorIndex?: number;
  topmost?: boolean;
}

export function matchWindowCandidate(
  windows: OsWindowInfo[],
  query: { hwnd?: string; pid?: number; processName?: string; title?: string },
): OsWindowInfo | null {
  if (query.hwnd) {
    const target = query.hwnd.toLowerCase();
    return windows.find((w) => w.hwnd.toLowerCase() === target) ?? null;
  }
  if (query.pid !== undefined) {
    return windows.find((w) => w.pid === query.pid) ?? null;
  }
  if (query.processName) {
    const pn = query.processName.toLowerCase();
    return windows.find((w) => w.processName.toLowerCase().includes(pn)) ?? null;
  }
  if (query.title) {
    const t = query.title.toLowerCase();
    return windows.find((w) => w.title.toLowerCase().includes(t)) ?? null;
  }
  return windows.find((w) => w.foreground) ?? windows[0] ?? null;
}

export async function executeOsWindow(input: OsWindowInput): Promise<Record<string, unknown>> {
  return winInputHelper.call('window', {
    action: input.action,
    hwnd: input.hwnd,
    pid: input.pid,
    processName: input.processName,
    title: input.title,
    x: input.x,
    y: input.y,
    width: input.width,
    height: input.height,
    snap: input.snap,
    monitorIndex: input.monitorIndex,
    topmost: input.topmost,
  });
}
