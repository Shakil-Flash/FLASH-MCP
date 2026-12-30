import { describe, expect, it } from 'vitest';
import { CURSOR_BOOTSTRAP_SCRIPT } from '../../src/actions/cursor.js';
import { isModalSafeToDismiss } from '../../src/actions/popups.js';
import { CursorModeSchema } from '../../src/config/schema.js';
import { detectPlaceholderLinks, scoreYouTubeCandidate } from '../../src/mcp/recipes.js';

describe('Phase 3 — Cursor Modes, Popup Safety & Smart Recipes', () => {
  it('ranks official full episode ahead of review/top-5 listicle videos', () => {
    const review = scoreYouTubeCandidate(
      { title: '5 PAKISTANI DRAMAS YOU SHOULD WATCH BEFORE DYING ! Part 01 Top 5', channel: 'Reviewer', meta: '• 1.8M', href: '/watch?v=aaa' },
      'best pak drama',
    );
    const ep1 = scoreYouTubeCandidate(
      { title: 'Suno Chanda Episode #1 HUM TV Drama - Farhan Saeed & Iqra Aziz', channel: 'HUM TV', meta: '• 92M', href: '/watch?v=bbb' },
      'best pak drama',
    );
    const shortClip = scoreYouTubeCandidate(
      { title: 'Best Pakistani Drama Scene #shorts', channel: 'Clips', href: '/shorts/ccc' },
      'best pak drama',
    );
    expect(ep1.score).toBeGreaterThan(review.score);
    expect(review.score).toBeGreaterThan(shortClip.score);
  });

  it('detects placeholder/root social links while allowing real profiles', () => {
    const issues = detectPlaceholderLinks([
      { text: 'FB', href: 'https://facebook.com' },
      { text: 'IG', href: 'https://instagram.com/' },
      { text: 'WA', href: 'https://wa.me/' },
      { text: 'GH', href: 'https://github.com/Shakil-Flash' },
      { text: 'Admin', href: '/admin' },
      { text: 'Stub', href: '#' },
    ]);
    expect(issues.map((i) => i.text)).toEqual(['FB', 'IG', 'WA', 'Stub']);
  });

  it('refuses to auto-dismiss auth, payment, destructive, or CAPTCHA modals', () => {
    expect(isModalSafeToDismiss('We use cookies to improve your experience.')).toBe(true);
    expect(isModalSafeToDismiss('Enter your password to sign in')).toBe(false);
    expect(isModalSafeToDismiss('Verify you are human captcha')).toBe(false);
    expect(isModalSafeToDismiss('Complete payment checkout')).toBe(false);
    expect(isModalSafeToDismiss('Confirm delete account')).toBe(false);
  });

  it('exports valid persistent cursor bootstrap script and CursorMode enum', () => {
    expect(CURSOR_BOOTSTRAP_SCRIPT).toContain('__flash_mcp_visual_cursor__');
    expect(CursorModeSchema.parse('demo')).toBe('demo');
    expect(() => CursorModeSchema.parse('invalid')).toThrow();
  });
});
