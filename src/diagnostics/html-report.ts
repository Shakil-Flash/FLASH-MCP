import fs from 'node:fs';
import path from 'node:path';
import type { SiteAuditReport } from '../mcp/recipes.js';

function esc(s: unknown): string {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
}

function ringColor(score: number): string {
  if (score >= 90) return '#34d399';
  if (score >= 70) return '#fbbf24';
  return '#f87171';
}

/**
 * Generates a standalone, self-contained, shareable HTML audit report
 * with score rings, asset bloat bars, placeholder links, and A11y/SEO issues.
 */
export function generateAuditHtmlReport(
  report: SiteAuditReport,
  screenshots: { desktopBase64?: string; mobileBase64?: string } = {},
): string {
  const maxKb = Math.max(1, ...report.heavyAssets.map((a) => a.kb));
  const ring = (label: string, score: number) => `
    <div class="ring-card">
      <div class="ring" style="--p:${score};--c:${ringColor(score)}"><span>${score}</span></div>
      <div class="ring-label">${esc(label)}</div>
    </div>`;

  const assetRows = report.heavyAssets
    .map((a) => `<tr><td class="mono">${esc(a.url)}</td><td>${esc(a.type ?? '')}</td><td><div class="bar"><div style="width:${Math.round((a.kb / maxKb) * 100)}%"></div></div></td><td class="num">${a.kb} KB</td></tr>`)
    .join('');

  const linkRows = report.placeholderLinks.length
    ? report.placeholderLinks.map((l) => `<li><strong>${esc(l.text || '(no text)')}</strong> — <code>${esc(l.href)}</code> <span class="muted">(${esc(l.reason)})</span></li>`).join('')
    : '<li class="ok">No placeholder/broken social links found ✓</li>';

  const issueRows = report.audit.issues.length
    ? report.audit.issues.map((i) => `<li><span class="pill ${esc(i.severity)}">${esc(i.severity)}</span> <strong>${esc(i.code)}</strong> — ${esc(i.message)}</li>`).join('')
    : '<li class="ok">Zero A11y/SEO issues found ✓</li>';

  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>FLASH Audit — ${esc(report.title || report.url)}</title>
<style>
  body{margin:0;background:#080c14;color:#edf2fc;font:14px/1.55 system-ui,-apple-system,sans-serif;padding:28px}
  .wrap{max-width:1080px;margin:0 auto}
  h1{margin:0 0 4px;font-size:24px} h2{font-size:15px;color:#8fa4c8;text-transform:uppercase;letter-spacing:.06em;margin:0 0 12px}
  .muted{color:#8fa4c8;font-size:13px}.ok{color:#34d399}
  .rings{display:grid;grid-template-columns:repeat(3,1fr);gap:14px;margin:20px 0}
  .ring-card,.card{background:#101726;border:1px solid #202d47;border-radius:14px;padding:18px;margin-bottom:16px}
  .ring-card{display:flex;align-items:center;gap:16px;margin-bottom:0}
  .ring{width:68px;height:68px;border-radius:50%;background:conic-gradient(var(--c) calc(var(--p)*1%),#1c273e 0);display:grid;place-items:center;flex-shrink:0}
  .ring span{width:52px;height:52px;border-radius:50%;background:#101726;display:grid;place-items:center;font:800 18px ui-monospace,monospace}
  .ring-label{font-weight:700;font-size:15px}
  .kpis{display:grid;grid-template-columns:repeat(4,1fr);gap:12px;margin-bottom:16px}
  .kpi{background:#0b111e;border:1px solid #1d2940;border-radius:10px;padding:12px}
  .kpi small{color:#8fa4c8;display:block;font-size:11px;text-transform:uppercase}
  .kpi strong{font:700 18px ui-monospace,monospace}
  table{width:100%;border-collapse:collapse;font-size:12.5px}td{padding:7px 8px;border-bottom:1px solid #1b263d}
  .mono{font-family:ui-monospace,monospace;max-width:460px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
  .num{text-align:right;font-family:ui-monospace,monospace;white-space:nowrap}
  .bar{height:8px;width:160px;background:#1b263d;border-radius:999px;overflow:hidden}.bar div{height:100%;background:#38bdf8}
  ul{padding-left:18px;margin:0}li{margin:6px 0}
  .pill{padding:2px 7px;border-radius:999px;font-size:11px;font-weight:700;text-transform:uppercase}
  .error{background:#451a1d;color:#fca5a5}.warning{background:#42300b;color:#fde68a}.info{background:#122940;color:#7dd3fc}
  .shots{display:grid;grid-template-columns:2fr 1fr;gap:14px}.shots img{width:100%;border-radius:10px;border:1px solid #202d47}
  code{background:#070b12;padding:2px 5px;border-radius:5px;font-family:ui-monospace,monospace;font-size:12px}
</style></head><body><div class="wrap">
  <h1>⚡ FLASH MCP Site Audit</h1>
  <div class="muted">${esc(report.title)} · <a style="color:#38bdf8" href="${esc(report.url)}">${esc(report.url)}</a> · Generated ${new Date().toISOString()}</div>
  <div class="rings">
    ${ring('Overall', report.audit.score)}
    ${ring('Accessibility', report.audit.a11yScore)}
    ${ring('SEO', report.audit.seoScore)}
  </div>
  <div class="card"><div class="kpis">
    <div class="kpi"><small>Total Weight</small><strong>${report.totalTransferKb} KB</strong></div>
    <div class="kpi"><small>Images</small><strong>${report.imageTransferKb} KB</strong></div>
    <div class="kpi"><small>TTFB / Load</small><strong>${report.perf.ttfbMs} / ${report.perf.loadMs} ms</strong></div>
    <div class="kpi"><small>Canvases / Errors</small><strong>${report.canvasCount} / ${report.consoleErrors.length}</strong></div>
  </div>
  <div class="muted">Desktop overflowX: <strong>${report.desktopOverflowX}</strong> · Mobile overflowX: <strong>${report.mobileOverflowX}</strong>${report.adminProbe ? ` · /admin probe: <strong>${report.adminProbe.status}${report.adminProbe.looksUnauthenticated ? ' (unauthenticated UI)' : ''}</strong>` : ''}</div></div>
  ${screenshots.desktopBase64 || screenshots.mobileBase64 ? `<div class="card"><h2>Screenshots</h2><div class="shots">${screenshots.desktopBase64 ? `<img src="data:image/jpeg;base64,${screenshots.desktopBase64}" alt="Desktop">` : ''}${screenshots.mobileBase64 ? `<img src="data:image/jpeg;base64,${screenshots.mobileBase64}" alt="Mobile">` : ''}</div></div>` : ''}
  <div class="card"><h2>Heaviest Assets</h2><table>${assetRows}</table></div>
  <div class="card"><h2>Placeholder / Broken Links</h2><ul>${linkRows}</ul></div>
  <div class="card"><h2>A11y &amp; SEO Findings</h2><ul>${issueRows}</ul></div>
  ${report.mergedHeadings.length ? `<div class="card"><h2>Merged Heading Spacing Check</h2><div class="muted">${report.mergedHeadings.map((h) => `<code>${esc(h)}</code>`).join(' · ')}</div></div>` : ''}
</div></body></html>`;
}

export function saveAuditHtmlReport(
  outPath: string,
  report: SiteAuditReport,
  screenshots?: { desktopBase64?: string; mobileBase64?: string },
): string {
  const abs = path.resolve(outPath);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, generateAuditHtmlReport(report, screenshots), 'utf8');
  return abs;
}
