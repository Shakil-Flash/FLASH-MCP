import type { FlashTab } from '../engine/tab.js';

export interface AuditIssue {
  severity: 'error' | 'warning' | 'info';
  category: 'a11y' | 'seo';
  code: string;
  message: string;
  count?: number;
  samples?: string[];
}

export interface AuditReport {
  url: string;
  score: number;
  a11yScore: number;
  seoScore: number;
  issueCount: number;
  issues: AuditIssue[];
}

/**
 * Zero-dependency in-page Accessibility + SEO audit executed in a single
 * CDP Runtime.evaluate call.
 */
export async function runPageAudit(tab: FlashTab): Promise<AuditReport> {
  const res = await tab.session.send<{ result?: { value?: AuditReport } }>('Runtime.evaluate', {
    expression: `(() => {
      const issues = [];
      let a11yPenalty = 0;
      let seoPenalty = 0;
      const push = (sev, cat, code, msg, samples) => {
        issues.push({ severity: sev, category: cat, code, message: msg, ...(samples ? { count: samples.length, samples: samples.slice(0, 5) } : {}) });
        const p = sev === 'error' ? 12 : sev === 'warning' ? 6 : 2;
        if (cat === 'a11y') a11yPenalty += p; else seoPenalty += p;
      };

      // A11y checks
      if (!document.documentElement.lang) {
        push('error', 'a11y', 'missing-lang', 'Document <html> is missing a lang attribute');
      }
      const imgsNoAlt = Array.from(document.querySelectorAll('img')).filter((i) => !i.hasAttribute('alt')).map((i) => i.getAttribute('src') || '<img/>');
      if (imgsNoAlt.length > 0) {
        push('error', 'a11y', 'img-missing-alt', imgsNoAlt.length + ' image(s) missing alt attribute', imgsNoAlt);
      }
      const unlabeledInputs = Array.from(document.querySelectorAll('input:not([type="hidden"]):not([type="submit"]):not([type="button"]):not([type="reset"]),select,textarea')).filter((el) => {
        const id = el.id;
        const hasFor = id && document.querySelector('label[for="' + CSS.escape(id) + '"]');
        const wrapped = el.closest('label');
        return !hasFor && !wrapped && !el.getAttribute('aria-label') && !el.getAttribute('aria-labelledby') && !el.getAttribute('title');
      }).map((el) => el.id || el.name || el.tagName.toLowerCase());
      if (unlabeledInputs.length > 0) {
        push('error', 'a11y', 'input-missing-label', unlabeledInputs.length + ' form control(s) missing accessible label', unlabeledInputs);
      }
      const emptyBtns = Array.from(document.querySelectorAll('button')).filter((b) =>
        !(b.innerText || '').trim() && !b.getAttribute('aria-label') && !b.getAttribute('aria-labelledby') && !b.getAttribute('title')
      ).map((b) => b.id || b.className || '<button/>');
      if (emptyBtns.length > 0) {
        push('error', 'a11y', 'button-empty-name', emptyBtns.length + ' button(s) have no accessible name', emptyBtns);
      }
      const emptyLinks = Array.from(document.querySelectorAll('a[href]')).filter((a) =>
        !(a.innerText || '').trim() && !a.getAttribute('aria-label') && !a.querySelector('img[alt]')
      ).map((a) => a.getAttribute('href') || '<a/>');
      if (emptyLinks.length > 0) {
        push('warning', 'a11y', 'link-empty-name', emptyLinks.length + ' link(s) have no accessible text', emptyLinks);
      }
      const seenIds = new Map();
      const dupIds = [];
      for (const el of document.querySelectorAll('[id]')) {
        const id = el.id;
        if (!id) continue;
        seenIds.set(id, (seenIds.get(id) || 0) + 1);
        if (seenIds.get(id) === 2) dupIds.push(id);
      }
      if (dupIds.length > 0) {
        push('warning', 'a11y', 'duplicate-ids', dupIds.length + ' duplicate DOM id(s) found', dupIds);
      }
      const headings = Array.from(document.querySelectorAll('h1,h2,h3,h4,h5,h6')).map((h) => Number(h.tagName[1]));
      const skips = [];
      for (let i = 1; i < headings.length; i++) {
        if (headings[i] - headings[i - 1] > 1) skips.push('h' + headings[i - 1] + '->h' + headings[i]);
      }
      if (skips.length > 0) {
        push('warning', 'a11y', 'heading-skip', 'Heading hierarchy skips levels', skips);
      }

      // SEO checks
      const title = (document.title || '').trim();
      if (!title) push('error', 'seo', 'missing-title', 'Document <title> is missing or empty');
      else if (title.length > 65) push('info', 'seo', 'long-title', 'Document <title> exceeds 65 chars (' + title.length + ')');

      const metaDesc = document.querySelector('meta[name="description"]')?.getAttribute('content')?.trim();
      if (!metaDesc) push('warning', 'seo', 'missing-description', 'Missing <meta name="description">');

      const h1Count = headings.filter((h) => h === 1).length;
      if (h1Count === 0) push('warning', 'seo', 'missing-h1', 'Page has no <h1> heading');
      else if (h1Count > 1) push('info', 'seo', 'multiple-h1', 'Page has ' + h1Count + ' <h1> headings');

      if (!document.querySelector('link[rel="canonical"]')) {
        push('info', 'seo', 'missing-canonical', 'Missing <link rel="canonical">');
      }
      if (!document.querySelector('meta[name="viewport"]')) {
        push('warning', 'seo', 'missing-viewport', 'Missing <meta name="viewport">');
      }
      if (!document.querySelector('meta[property="og:title"]')) {
        push('info', 'seo', 'missing-og-title', 'Missing OpenGraph og:title tag');
      }

      const a11yScore = Math.max(0, 100 - a11yPenalty);
      const seoScore = Math.max(0, 100 - seoPenalty);
      return {
        url: location.href,
        score: Math.round((a11yScore + seoScore) / 2),
        a11yScore,
        seoScore,
        issueCount: issues.length,
        issues,
      };
    })()`,
    returnByValue: true,
  });

  return (
    res.result?.value ?? {
      url: tab.url,
      score: 0,
      a11yScore: 0,
      seoScore: 0,
      issueCount: 0,
      issues: [],
    }
  );
}
