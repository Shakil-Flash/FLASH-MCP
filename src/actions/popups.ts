import type { FlashTab } from '../engine/tab.js';

export const BENIGN_DISMISS_LABELS = [
  'reject all',
  'decline all',
  'accept all',
  'accept cookies',
  'allow all',
  'got it',
  'i agree',
  'dismiss',
  'close',
  'no thanks',
  'not now',
];

export const UNSAFE_MODAL_KEYWORDS = [
  'password',
  'sign in',
  'log in',
  'verification',
  'captcha',
  'credit card',
  'checkout',
  'payment',
  'delete',
  'remove account',
];

/**
 * Pure safety checker verifying a modal text does not represent an auth,
 * payment, destructive confirmation, or anti-bot screen before dismissing.
 */
export function isModalSafeToDismiss(modalText: string): boolean {
  const lower = modalText.toLowerCase();
  return !UNSAFE_MODAL_KEYWORDS.some((kw) => lower.includes(kw));
}

/**
 * Conservatively dismisses benign cookie-consent / newsletter banners.
 * Never touches auth, payment, destructive, or CAPTCHA dialogs.
 */
export async function dismissBenignPopups(tab: FlashTab): Promise<{ dismissed: boolean; label?: string }> {
  const res = await tab.session
    .send<{ result?: { value?: { dismissed: boolean; label?: string } } }>('Runtime.evaluate', {
      expression: `((allowLabels, unsafeWords) => {
        const dialogs = Array.from(document.querySelectorAll('[role="dialog"], [aria-modal="true"], [class*="cookie" i], [id*="cookie" i], [class*="consent" i], [id*="consent" i]'));
        for (const d of dialogs) {
          const rect = d.getBoundingClientRect();
          if (rect.width < 120 || rect.height < 40) continue;
          const style = getComputedStyle(d);
          if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) continue;
          if (d.querySelector('input[type="password"], iframe[src*="captcha" i], iframe[src*="recaptcha" i], iframe[src*="hcaptcha" i], iframe[src*="turnstile" i]')) continue;
          const txt = (d.innerText || '').toLowerCase();
          if (unsafeWords.some((w) => txt.includes(w))) continue;
          const buttons = Array.from(d.querySelectorAll('button, a[role="button"]'));
          for (const lbl of allowLabels) {
            const btn = buttons.find((b) => {
              const t = (b.innerText || b.getAttribute('aria-label') || '').trim().toLowerCase();
              return t === lbl || t.startsWith(lbl);
            });
            if (btn && btn.offsetParent !== null) {
              btn.click();
              return { dismissed: true, label: lbl };
            }
          }
        }
        return { dismissed: false };
      })(${JSON.stringify(BENIGN_DISMISS_LABELS)}, ${JSON.stringify(UNSAFE_MODAL_KEYWORDS)})`,
      returnByValue: true,
    })
    .catch(() => null);
  return res?.result?.value ?? { dismissed: false };
}
