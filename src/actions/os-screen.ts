import { winInputHelper } from './win-helper.js';

export type OsScreenAction = 'monitors' | 'capture';

export interface OsScreenInput {
  action: OsScreenAction;
  monitorIndex?: number;
  hwnd?: string;
  windowTitle?: string;
  processName?: string;
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  format?: 'jpeg' | 'png';
  quality?: number;
  maxWidth?: number;
}

export interface OsScreenCaptureResult {
  mimeType: string;
  base64: string;
  originX: number;
  originY: number;
  sourceWidth: number;
  sourceHeight: number;
  width: number;
  height: number;
  scaleX: number;
  scaleY: number;
}

export function clampCaptureRegion(
  region: { x: number; y: number; width: number; height: number },
  bounds: { x: number; y: number; width: number; height: number },
): { x: number; y: number; width: number; height: number } {
  const x = Math.max(bounds.x, Math.round(region.x));
  const y = Math.max(bounds.y, Math.round(region.y));
  const right = Math.min(bounds.x + bounds.width, Math.round(region.x + region.width));
  const bottom = Math.min(bounds.y + bounds.height, Math.round(region.y + region.height));
  return {
    x,
    y,
    width: Math.max(1, right - x),
    height: Math.max(1, bottom - y),
  };
}

export async function executeOsScreen(input: OsScreenInput): Promise<Record<string, unknown>> {
  return winInputHelper.call(
    'screen',
    {
      action: input.action,
      monitorIndex: input.monitorIndex,
      hwnd: input.hwnd,
      windowTitle: input.windowTitle,
      processName: input.processName,
      x: input.x,
      y: input.y,
      width: input.width,
      height: input.height,
      format: input.format ?? 'jpeg',
      quality: input.quality ?? 72,
      maxWidth: input.maxWidth ?? 1600,
    },
    20000,
  );
}
