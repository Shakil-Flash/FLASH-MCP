import { runPageAudit } from '../diagnostics/audit.js';
import { collectPerfMetrics } from '../diagnostics/perf.js';
import type { FlashTab } from '../engine/tab.js';
import type { FlashRuntime } from '../mcp/runtime.js';

export interface YouTubeCandidate {
  title: string;
  channel?: string;
  meta?: string;
  href: string;
  durationText?: string;
}

export interface ScoredMediaCandidate extends YouTubeCandidate {
  score: number;
  reasons: string[];
}

const LISTICLE_RE = /\b(top\s*\d+|best\s*\d+|before\s+(you\s+)?die|before\s+dying|ranked|ranking|review|reaction|explained|recap|compilation|trailer|teaser|shorts?)\b/i;
const EPISODE_RE = /\b(ep(isode)?\.?\s*#?0?1\b|full\s+episode|full\s+movie|full\s+drama|official\s+video|official\s+audio)\b/i;
const OFFICIAL_CHANNEL_RE = /\b(hum\s*tv|ary\s*digital|geo|har\s*pal\s*geo|green\s*tv|t-series|sony|zee\s*music|official|vevo|hum\s*comedy)\b/i;

/**
 * Pure transparent candidate scorer for YouTube results so `play_media`
 * chooses actual full episodes/songs instead of review or top-10 list videos.
 */
export function scoreYouTubeCandidate(item: YouTubeCandidate, query: string): ScoredMediaCandidate {
  const qLower = query.toLowerCase();
  const titleLower = item.title.toLowerCase();
  const chLower = (item.channel ?? '').toLowerCase();
  const wantsReview = /\b(review|top\s*\d+|rank|trailer|reaction|shorts?)\b/i.test(qLower);

  let score = 0;
  const reasons: string[] = [];

  if (/\/shorts\//i.test(item.href) || /#shorts?\b/i.test(item.title)) {
    if (!/shorts?/i.test(qLower)) {
      score -= 80;
      reasons.push('-80 shorts');
    }
  }
  if (!wantsReview && LISTICLE_RE.test(titleLower)) {
    score -= 60;
    reasons.push('-60 review/listicle');
  }
  if (EPISODE_RE.test(titleLower)) {
    score += 40;
    reasons.push('+40 full episode/official');
  }
  if (OFFICIAL_CHANNEL_RE.test(chLower)) {
    score += 25;
    reasons.push('+25 official channel');
  }

  // Bonus for matching query tokens directly in title
  const tokens = qLower.split(/\s+/).filter((t) => t.length > 2 && !['best', 'play', 'song', 'full', 'watch'].includes(t));
  const matched = tokens.filter((t) => titleLower.includes(t)).length;
  if (matched > 0) {
    score += matched * 10;
    reasons.push(`+${matched * 10} title match`);
  }

  // Bonus for million-view classics
  if (item.meta && /\b(\d+(?:\.\d+)?)\s*M\b/i.test(item.meta)) {
    score += 12;
    reasons.push('+12 high views');
  }

  return { ...item, score, reasons };
}

export interface PlaceholderLinkIssue {
  text: string;
  href: string;
  reason: string;
}

const ROOT_SOCIAL_HOSTS = new Set([
  'facebook.com',
  'www.facebook.com',
  'instagram.com',
  'www.instagram.com',
  'x.com',
  'www.x.com',
  'twitter.com',
  'www.twitter.com',
  'linkedin.com',
  'www.linkedin.com',
  'youtube.com',
  'www.youtube.com',
  'github.com',
  'www.github.com',
]);

export function detectPlaceholderLinks(links: Array<{ text: string; href: string }>): PlaceholderLinkIssue[] {
  const issues: PlaceholderLinkIssue[] = [];
  for (const l of links) {
    const raw = (l.href ?? '').trim();
    if (!raw || raw === '#' || /^javascript:/i.test(raw)) {
      issues.push({ text: l.text, href: raw, reason: 'Empty or stub href' });
      continue;
    }
    try {
      const u = new URL(raw);
      const host = u.hostname.toLowerCase();
      const pathTrim = u.pathname.replace(/\/+$/, '');
      if (host === 'wa.me' && !pathTrim) {
        issues.push({ text: l.text, href: raw, reason: 'Empty WhatsApp phone number (wa.me/)' });
      } else if (ROOT_SOCIAL_HOSTS.has(host) && !pathTrim) {
        issues.push({ text: l.text, href: raw, reason: `Generic social root URL (${host}) missing profile path` });
      }
    } catch {
      // Relative URLs like /admin or /about are valid
    }
  }
  return issues;
}

export interface SiteAuditReport {
  url: string;
  title: string;
  audit: Awaited<ReturnType<typeof runPageAudit>>;
  perf: Awaited<ReturnType<typeof collectPerfMetrics>>;
  totalTransferKb: number;
  imageTransferKb: number;
  heavyAssets: Array<{ url: string; type?: string; kb: number; ms?: number }>;
  placeholderLinks: PlaceholderLinkIssue[];
  canvasCount: number;
  desktopOverflowX: boolean;
  mobileOverflowX: boolean;
  mergedHeadings: string[];
  consoleErrors: string[];
  consoleWarnings: string[];
  failedNetwork: Array<{ status?: number; url: string; error?: string }>;
  adminProbe?: { url: string; status?: number; looksUnauthenticated: boolean };
}

export async function runSiteAudit(
  runtime: FlashRuntime,
  tab: FlashTab,
  url: string,
  options: { checkAdmin?: boolean } = {},
): Promise<SiteAuditReport> {
  await runtime.tabs.applyEmulation(tab, { width: 1440, height: 900, mobile: false, deviceScaleFactor: 1 });
  await runtime.navigate(tab, url, 'load');
  await new Promise((r) => setTimeout(r, 800));

  const [audit, perf] = await Promise.all([runPageAudit(tab), collectPerfMetrics(tab)]);
  const domRes = await tab.session.send<{
    result?: {
      value?: {
        title: string;
        desktopOverflowX: boolean;
        canvasCount: number;
        links: Array<{ text: string; href: string }>;
        mergedHeadings: string[];
      };
    };
  }>('Runtime.evaluate', {
    expression: `(() => {
      const links = Array.from(document.querySelectorAll('a[href]')).map((a) => ({
        text: (a.textContent || '').trim().slice(0, 50),
        href: a.getAttribute('href') || '',
      }));
      const mergedHeadings = Array.from(document.querySelectorAll('h1,h2,h3'))
        .map((h) => (h.textContent || '').trim())
        .filter((t) => /[a-z][A-Z][a-z]|[A-Z]{10,}/.test(t))
        .slice(0, 10);
      return {
        title: document.title,
        desktopOverflowX: document.documentElement.scrollWidth > window.innerWidth,
        canvasCount: document.querySelectorAll('canvas').length,
        links,
        mergedHeadings,
      };
    })()`,
    returnByValue: true,
  });

  const dom = domRes.result?.value ?? { title: tab.title, desktopOverflowX: false, canvasCount: 0, links: [], mergedHeadings: [] };
  const totalBytes = tab.networkEntries.reduce((s, n) => s + (n.encodedBytes ?? 0), 0);
  const imageBytes = tab.networkEntries
    .filter((n) => n.resourceType === 'Image')
    .reduce((s, n) => s + (n.encodedBytes ?? 0), 0);
  const heavyAssets = [...tab.networkEntries]
    .sort((a, b) => (b.encodedBytes ?? 0) - (a.encodedBytes ?? 0))
    .slice(0, 10)
    .map((n) => ({
      url: n.url.slice(0, 110),
      type: n.resourceType,
      kb: Math.round(((n.encodedBytes ?? 0) / 1024) * 10) / 10,
      ms: n.durationMs,
    }));

  const consoleErrors = tab.consoleEntries.filter((c) => c.level === 'error' || c.level === 'exception').map((c) => c.text);
  const consoleWarnings = tab.consoleEntries.filter((c) => c.level === 'warn').map((c) => c.text).slice(0, 12);
  const failedNetwork = tab.networkEntries
    .filter((n) => n.failed || (n.status !== undefined && n.status >= 400))
    .map((n) => ({ status: n.status, url: n.url, error: n.errorText }));

  // Mobile overflow check
  await runtime.tabs.applyEmulation(tab, { width: 390, height: 844, mobile: true, deviceScaleFactor: 2 });
  await new Promise((r) => setTimeout(r, 250));
  const mobRes = await tab.session.send<{ result?: { value?: boolean } }>('Runtime.evaluate', {
    expression: 'document.documentElement.scrollWidth > window.innerWidth',
    returnByValue: true,
  });
  const mobileOverflowX = Boolean(mobRes.result?.value);
  await runtime.tabs.applyEmulation(tab, { width: 1440, height: 900, mobile: false, deviceScaleFactor: 1 });

  let adminProbe: SiteAuditReport['adminProbe'];
  if (options.checkAdmin !== false) {
    try {
      const adminUrl = new URL('/admin', url).href;
      const res = await fetch(adminUrl, { redirect: 'manual' });
      const text = res.status === 200 ? (await res.text()).slice(0, 2000).toLowerCase() : '';
      const looksUnauthenticated = res.status === 200 && !text.includes('password') && (text.includes('cms') || text.includes('admin'));
      adminProbe = { url: adminUrl, status: res.status, looksUnauthenticated };
    } catch {
      // ignore unreachable probe
    }
  }

  return {
    url: tab.url,
    title: dom.title,
    audit,
    perf,
    totalTransferKb: Math.round((totalBytes / 1024) * 10) / 10,
    imageTransferKb: Math.round((imageBytes / 1024) * 10) / 10,
    heavyAssets,
    placeholderLinks: detectPlaceholderLinks(dom.links),
    canvasCount: dom.canvasCount,
    desktopOverflowX: dom.desktopOverflowX,
    mobileOverflowX,
    mergedHeadings: dom.mergedHeadings,
    consoleErrors,
    consoleWarnings,
    failedNetwork,
    adminProbe,
  };
}

export async function runDeployCheck(
  runtime: FlashRuntime,
  tab: FlashTab,
  url: string,
  expectedText?: string,
): Promise<{
  ok: boolean;
  url: string;
  title: string;
  httpStatus?: number;
  loadMs: number;
  textChars: number;
  consoleErrors: string[];
  failedNetwork: Array<{ status?: number; url: string }>;
  expectedTextFound?: boolean;
}> {
  let httpStatus: number | undefined;
  try {
    const r = await fetch(url);
    httpStatus = r.status;
  } catch {
    httpStatus = undefined;
  }
  const t0 = performance.now();
  await runtime.navigate(tab, url, 'networkidle');
  const loadMs = Math.round(performance.now() - t0);
  const bodyRes = await tab.session.send<{ result?: { value?: string } }>('Runtime.evaluate', {
    expression: 'document.body ? document.body.innerText.trim() : ""',
    returnByValue: true,
  });
  const bodyText = bodyRes.result?.value ?? '';
  const consoleErrors = tab.consoleEntries.filter((c) => c.level === 'error' || c.level === 'exception').map((c) => c.text);
  const failedNetwork = tab.networkEntries
    .filter((n) => n.failed || (n.status !== undefined && n.status >= 400))
    .map((n) => ({ status: n.status, url: n.url }));
  const expectedTextFound = expectedText ? bodyText.toLowerCase().includes(expectedText.toLowerCase()) : undefined;
  const ok =
    (httpStatus === undefined || (httpStatus >= 200 && httpStatus < 400)) &&
    consoleErrors.length === 0 &&
    failedNetwork.length === 0 &&
    bodyText.length > 0 &&
    (expectedTextFound === undefined || expectedTextFound);

  return {
    ok,
    url: tab.url,
    title: tab.title,
    httpStatus,
    loadMs,
    textChars: bodyText.length,
    consoleErrors,
    failedNetwork,
    expectedTextFound,
  };
}

export async function detectHumanHandoffWall(
  tab: FlashTab,
): Promise<{ blocked: boolean; kind?: 'login' | '2fa' | 'captcha' | 'verification'; reason?: string }> {
  const res = await tab.session
    .send<{ result?: { value?: { blocked: boolean; kind?: 'login' | '2fa' | 'captcha' | 'verification'; reason?: string } } }>(
      'Runtime.evaluate',
      {
        expression: `(() => {
          const url = location.href.toLowerCase();
          const txt = (document.body?.innerText || '').toLowerCase().slice(0, 3000);
          if (document.querySelector('iframe[src*="captcha" i], iframe[src*="recaptcha" i], iframe[src*="hcaptcha" i], iframe[src*="turnstile" i]') || /verify you are human|checking your browser|are you a robot/.test(txt)) {
            return { blocked: true, kind: 'captcha', reason: 'Human verification / CAPTCHA detected — complete directly in browser.' };
          }
          if (/2fa|two-factor|one-time|verification code|enter the code/.test(txt) || /\\/2fa|\\/mfa|\\/verify/.test(url)) {
            return { blocked: true, kind: '2fa', reason: 'Two-factor verification screen detected.' };
          }
          if (document.querySelector('input[type="password"]') || /\\/login|\\/signin|\\/sign_in|\\/auth/.test(url)) {
            return { blocked: true, kind: 'login', reason: 'Sign-in screen detected.' };
          }
          return { blocked: false };
        })()`,
        returnByValue: true,
      },
    )
    .catch(() => null);
  return res?.result?.value ?? { blocked: false };
}
