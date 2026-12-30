import type { FlashTab } from '../engine/tab.js';

export interface PerfMetrics {
  url: string;
  ttfbMs?: number;
  domContentLoadedMs?: number;
  loadMs?: number;
  fcpMs?: number;
  lcpMs?: number;
  cls?: number;
  domNodes: number;
  resourceCount: number;
  totalTransferBytes: number;
  jsHeapUsedMb?: number;
  jsHeapTotalMb?: number;
  networkErrors: number;
  consoleErrors: number;
}

export async function collectPerfMetrics(tab: FlashTab): Promise<PerfMetrics> {
  const [pagePerf, cdpPerf] = await Promise.all([
    tab.session
      .send<{ result?: { value?: Partial<PerfMetrics> } }>('Runtime.evaluate', {
        expression: `(async () => {
          const nav = performance.getEntriesByType('navigation')[0];
          const paints = performance.getEntriesByType('paint');
          const fcp = paints.find((p) => p.name === 'first-contentful-paint');
          const resources = performance.getEntriesByType('resource');
          const totalTransferBytes = resources.reduce((sum, r) => sum + (r.transferSize || 0), 0);
          let lcpMs;
          try {
            const lcps = performance.getEntriesByType('largest-contentful-paint');
            if (lcps && lcps.length > 0) lcpMs = Math.round(lcps[lcps.length - 1].startTime * 10) / 10;
          } catch {}
          let cls = 0;
          try {
            const shifts = performance.getEntriesByType('layout-shift');
            for (const s of shifts) if (!s.hadRecentInput) cls += s.value || 0;
          } catch {}
          const mem = performance.memory;
          return {
            url: location.href,
            ttfbMs: nav ? Math.round((nav.responseStart - nav.startTime) * 10) / 10 : undefined,
            domContentLoadedMs: nav ? Math.round(nav.domContentLoadedEventEnd * 10) / 10 : undefined,
            loadMs: nav && nav.loadEventEnd > 0 ? Math.round(nav.loadEventEnd * 10) / 10 : undefined,
            fcpMs: fcp ? Math.round(fcp.startTime * 10) / 10 : undefined,
            lcpMs,
            cls: Math.round(cls * 10000) / 10000,
            domNodes: document.getElementsByTagName('*').length,
            resourceCount: resources.length,
            totalTransferBytes,
            jsHeapUsedMb: mem ? Math.round((mem.usedJSHeapSize / 1048576) * 100) / 100 : undefined,
            jsHeapTotalMb: mem ? Math.round((mem.totalJSHeapSize / 1048576) * 100) / 100 : undefined,
          };
        })()`,
        returnByValue: true,
        awaitPromise: true,
      })
      .catch(() => null),
    tab.session.send<{ metrics?: Array<{ name: string; value: number }> }>('Performance.getMetrics').catch(() => null),
  ]);

  const v = pagePerf?.result?.value ?? {};
  const map = new Map<string, number>();
  for (const m of cdpPerf?.metrics ?? []) map.set(m.name, m.value);

  const networkErrors = tab.networkEntries.filter(
    (e) => e.failed || e.blocked || (e.status !== undefined && e.status >= 400),
  ).length;
  const consoleErrors = tab.consoleEntries.filter(
    (e) => e.level === 'error' || e.level === 'exception',
  ).length;

  return {
    url: v.url ?? tab.url,
    ttfbMs: v.ttfbMs,
    domContentLoadedMs: v.domContentLoadedMs,
    loadMs: v.loadMs,
    fcpMs: v.fcpMs,
    lcpMs: v.lcpMs,
    cls: v.cls,
    domNodes: v.domNodes ?? map.get('Nodes') ?? 0,
    resourceCount: v.resourceCount ?? 0,
    totalTransferBytes: v.totalTransferBytes ?? 0,
    jsHeapUsedMb:
      v.jsHeapUsedMb ?? (map.has('JSHeapUsedSize') ? Math.round((map.get('JSHeapUsedSize')! / 1048576) * 100) / 100 : undefined),
    jsHeapTotalMb:
      v.jsHeapTotalMb ?? (map.has('JSHeapTotalSize') ? Math.round((map.get('JSHeapTotalSize')! / 1048576) * 100) / 100 : undefined),
    networkErrors,
    consoleErrors,
  };
}
