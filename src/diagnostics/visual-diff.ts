import type { FlashTab } from '../engine/tab.js';
import { FlashError } from '../utils/errors.js';

export interface VisualDiffResult {
  width: number;
  height: number;
  totalPixels: number;
  diffPixels: number;
  diffPercent: number;
  dimensionMismatch: boolean;
  baselineSize: { width: number; height: number };
  currentSize: { width: number; height: number };
  changedBox: { x: number; y: number; width: number; height: number } | null;
  diffImageBase64?: string;
}

/**
 * Zero-dependency hardware-accelerated visual pixel diff executed inside Chromium's
 * Canvas2D engine. Avoids native C++ dependencies while returning exact diff stats
 * and an optional red-highlighted diff PNG.
 */
export async function compareScreenshotsInBrowser(
  tab: FlashTab,
  baselineBase64: string,
  currentBase64: string,
  options: { threshold?: number; includeDiffImage?: boolean } = {},
): Promise<VisualDiffResult> {
  const threshold = options.threshold ?? 16; // per-channel RGB tolerance (0..255)
  const includeDiffImage = options.includeDiffImage ?? false;

  const res = await tab.session.send<{
    result?: { value?: VisualDiffResult };
    exceptionDetails?: { text?: string };
  }>('Runtime.evaluate', {
    expression: `(async (b64A, b64B, thresh, emitImg) => {
      const load = (b64) => new Promise((resolve, reject) => {
        const img = new Image();
        img.onload = () => resolve(img);
        img.onerror = () => reject(new Error('Failed to decode screenshot image'));
        img.src = 'data:image/png;base64,' + b64;
      });
      const [a, b] = await Promise.all([load(b64A), load(b64B)]);
      const w = Math.max(a.width, b.width);
      const h = Math.max(a.height, b.height);
      const dimensionMismatch = a.width !== b.width || a.height !== b.height;

      const cA = document.createElement('canvas'); cA.width = w; cA.height = h;
      const xA = cA.getContext('2d', { willReadFrequently: true }); xA.drawImage(a, 0, 0);
      const dA = xA.getImageData(0, 0, w, h).data;

      const cB = document.createElement('canvas'); cB.width = w; cB.height = h;
      const xB = cB.getContext('2d', { willReadFrequently: true }); xB.drawImage(b, 0, 0);
      const dB = xB.getImageData(0, 0, w, h).data;

      let outCanvas = null, outCtx = null, outData = null;
      if (emitImg) {
        outCanvas = document.createElement('canvas'); outCanvas.width = w; outCanvas.height = h;
        outCtx = outCanvas.getContext('2d');
        outData = outCtx.createImageData(w, h);
      }

      let diffPixels = 0;
      let minX = w, minY = h, maxX = -1, maxY = -1;
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const i = (y * w + x) * 4;
          const dr = Math.abs(dA[i] - dB[i]);
          const dg = Math.abs(dA[i + 1] - dB[i + 1]);
          const db = Math.abs(dA[i + 2] - dB[i + 2]);
          const da = Math.abs(dA[i + 3] - dB[i + 3]);
          const changed = dr > thresh || dg > thresh || db > thresh || da > thresh;
          if (changed) {
            diffPixels++;
            if (x < minX) minX = x;
            if (y < minY) minY = y;
            if (x > maxX) maxX = x;
            if (y > maxY) maxY = y;
            if (outData) {
              outData.data[i] = 255; outData.data[i + 1] = 45; outData.data[i + 2] = 85; outData.data[i + 3] = 255;
            }
          } else if (outData) {
            const lum = Math.round((dB[i] + dB[i + 1] + dB[i + 2]) / 3 * 0.35);
            outData.data[i] = lum; outData.data[i + 1] = lum; outData.data[i + 2] = lum; outData.data[i + 3] = 255;
          }
        }
      }

      let diffImageBase64;
      if (outCtx && outData) {
        outCtx.putImageData(outData, 0, 0);
        diffImageBase64 = outCanvas.toDataURL('image/png').replace(/^data:image\\/png;base64,/, '');
      }

      const totalPixels = w * h;
      return {
        width: w,
        height: h,
        totalPixels,
        diffPixels,
        diffPercent: totalPixels > 0 ? Math.round((diffPixels / totalPixels) * 10000) / 100 : 0,
        dimensionMismatch,
        baselineSize: { width: a.width, height: a.height },
        currentSize: { width: b.width, height: b.height },
        changedBox: maxX >= 0 ? { x: minX, y: minY, width: maxX - minX + 1, height: maxY - minY + 1 } : null,
        ...(diffImageBase64 ? { diffImageBase64 } : {}),
      };
    })(${JSON.stringify(baselineBase64)}, ${JSON.stringify(currentBase64)}, ${threshold}, ${includeDiffImage})`,
    returnByValue: true,
    awaitPromise: true,
  });

  if (res.exceptionDetails || !res.result?.value) {
    throw new FlashError('ACTION_FAILED', `Visual diff failed: ${res.exceptionDetails?.text ?? 'unknown error'}`);
  }
  return res.result.value;
}
