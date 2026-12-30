import fs from 'node:fs';
import path from 'node:path';
import type { FlashTab } from '../engine/tab.js';

export interface PdfOptions {
  landscape?: boolean;
  printBackground?: boolean;
  scale?: number;
  paperWidth?: number;
  paperHeight?: number;
  savePath?: string;
}

export async function exportPdf(
  tab: FlashTab,
  options: PdfOptions = {},
): Promise<{ bytes: number; base64?: string; savedPath?: string }> {
  const res = await tab.session.send<{ data: string }>('Page.printToPDF', {
    landscape: Boolean(options.landscape),
    printBackground: options.printBackground !== false,
    scale: options.scale ?? 1,
    paperWidth: options.paperWidth ?? 8.5,
    paperHeight: options.paperHeight ?? 11,
  });
  const buf = Buffer.from(res.data, 'base64');
  if (options.savePath) {
    const abs = path.resolve(options.savePath);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, buf);
    return { bytes: buf.length, savedPath: abs };
  }
  return { bytes: buf.length, base64: res.data };
}

export async function exportMhtml(
  tab: FlashTab,
  options: { savePath?: string } = {},
): Promise<{ bytes: number; content?: string; savedPath?: string }> {
  const res = await tab.session.send<{ data: string }>('Page.captureSnapshot', {
    format: 'mhtml',
  });
  const content = res.data ?? '';
  const bytes = Buffer.byteLength(content, 'utf8');
  if (options.savePath) {
    const abs = path.resolve(options.savePath);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content, 'utf8');
    return { bytes, savedPath: abs };
  }
  return { bytes, content };
}
