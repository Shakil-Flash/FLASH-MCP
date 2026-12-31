import { winInputHelper } from './win-helper.js';

export interface OsOcrWord {
  text: string;
  rect: { x: number; y: number; w: number; h: number };
}

export interface OsOcrLine {
  text: string;
  rect: { x: number; y: number; w: number; h: number };
  words: OsOcrWord[];
}

export interface OsOcrInput {
  monitorIndex?: number;
  hwnd?: string;
  windowTitle?: string;
  processName?: string;
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  imageBase64?: string;
  findText?: string;
}

export interface OsOcrResult {
  ok: boolean;
  text: string;
  lineCount: number;
  lines: OsOcrLine[];
  matches?: Array<{ text: string; rect: { x: number; y: number; w: number; h: number }; cx: number; cy: number }>;
}

export function findOcrMatches(
  lines: OsOcrLine[],
  query: string,
): Array<{ text: string; rect: { x: number; y: number; w: number; h: number }; cx: number; cy: number }> {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const out: Array<{ text: string; rect: { x: number; y: number; w: number; h: number }; cx: number; cy: number }> = [];
  for (const ln of lines) {
    for (const wd of ln.words ?? []) {
      if (wd.text.toLowerCase().includes(q)) {
        out.push({
          text: wd.text,
          rect: wd.rect,
          cx: Math.round(wd.rect.x + wd.rect.w / 2),
          cy: Math.round(wd.rect.y + wd.rect.h / 2),
        });
      }
    }
    if (ln.text.toLowerCase().includes(q) && !out.some((m) => m.rect.y === ln.rect.y)) {
      out.push({
        text: ln.text,
        rect: ln.rect,
        cx: Math.round(ln.rect.x + ln.rect.w / 2),
        cy: Math.round(ln.rect.y + ln.rect.h / 2),
      });
    }
  }
  return out;
}

/**
 * Offline Windows 10/11 OCR (`Windows.Media.Ocr.OcrEngine`) returning text
 * plus exact DPI-aware clickable screen bounding boxes.
 */
export async function executeOsOcr(input: OsOcrInput): Promise<OsOcrResult> {
  const res = await winInputHelper.call<OsOcrResult>(
    'ocr',
    {
      monitorIndex: input.monitorIndex,
      hwnd: input.hwnd,
      windowTitle: input.windowTitle,
      processName: input.processName,
      x: input.x,
      y: input.y,
      width: input.width,
      height: input.height,
      imageBase64: input.imageBase64,
    },
    20000,
  );
  if (input.findText) {
    res.matches = findOcrMatches(res.lines ?? [], input.findText);
  }
  return res;
}
