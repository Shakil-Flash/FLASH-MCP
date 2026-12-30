import type { FlashTab } from '../engine/tab.js';

const CURSOR_ID = '__flash_mcp_visual_cursor__';

/**
 * Lightweight pre-navigation bootstrap script registered via
 * `Page.addScriptToEvaluateOnNewDocument` so the glowing cursor persists
 * seamlessly across full-page navigations and reloads.
 */
export const CURSOR_BOOTSTRAP_SCRIPT = `(() => {
  if (window.__flashCursorBooted) return;
  window.__flashCursorBooted = true;
  const init = () => {
    const id = ${JSON.stringify(CURSOR_ID)};
    if (!document.documentElement || document.getElementById(id)) return;
    const host = document.createElement('div');
    host.id = id;
    host.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:2147483647;overflow:hidden;';
    const sr = host.attachShadow({ mode: 'open' });
    sr.innerHTML = '<style>.cur{position:fixed;left:0;top:0;width:26px;height:26px;transform:translate(var(--x,80px),var(--y,80px));pointer-events:none;will-change:transform;transition:transform 220ms cubic-bezier(.22,1,.36,1),opacity .35s ease;filter:drop-shadow(0 2px 10px rgba(56,189,248,.95));opacity:.25}.pill{position:fixed;left:0;top:0;transform:translate(var(--px,102px),var(--py,100px));transition:transform 220ms cubic-bezier(.22,1,.36,1),opacity .25s ease;background:rgba(10,14,22,.92);color:#f0f6ff;border:1px solid rgba(56,189,248,.65);border-radius:999px;padding:3px 10px;font:600 11px/1.35 system-ui,-apple-system,sans-serif;white-space:nowrap;box-shadow:0 6px 18px rgba(0,0,0,.45)}.dot{position:fixed;width:8px;height:8px;margin:-4px 0 0 -4px;border-radius:50%;background:rgba(56,189,248,.65);pointer-events:none;animation:flashTrail .45s ease-out forwards}.ripple{position:fixed;width:34px;height:34px;margin:-17px 0 0 -17px;border:2.5px solid #38bdf8;border-radius:50%;pointer-events:none;box-shadow:0 0 12px rgba(56,189,248,.55);animation:flashRip .5s ease-out forwards}@keyframes flashTrail{from{transform:scale(1);opacity:.7}to{transform:scale(.2);opacity:0}}@keyframes flashRip{from{transform:scale(.3);opacity:.95}to{transform:scale(2);opacity:0}}</style><svg class="cur" viewBox="0 0 24 24" fill="none"><path d="M4 3l16 9.5-7 1.8-3.2 6.7L4 3z" fill="#38bdf8" stroke="#06090f" stroke-width="1.8" stroke-linejoin="round"/></svg><div class="pill" style="opacity:0"></div>';
    document.documentElement.appendChild(host);
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init, { once: true });
  else init();
})();`;

/**
 * Renders a smooth, unmistakable glowing mouse cursor inside the active
 * webpage viewport that glides from its previous position to each new target
 * with a soft comet trail, click ripple ring, and concise action pill.
 * Strictly `pointer-events: none` so it never intercepts clicks.
 */
export async function animateVisualCursor(
  tab: FlashTab,
  target: { x: number; y: number; click?: boolean; label?: string; durationMs?: number },
): Promise<void> {
  const dur = Math.max(120, Math.min(900, target.durationMs ?? 340));
  await tab.session
    .send(
      'Runtime.evaluate',
      {
        expression: `((id, tx, ty, doClick, label, dur) => {
          const doc = document;
          let host = doc.getElementById(id);
          if (!host) {
            host = doc.createElement('div');
            host.id = id;
            host.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:2147483647;overflow:hidden;';
            const sr = host.attachShadow({ mode: 'open' });
            sr.innerHTML = \`
              <style>
                .cur {
                  position:fixed; left:0; top:0; width:26px; height:26px;
                  transform:translate(var(--x,80px),var(--y,80px));
                  pointer-events:none; will-change:transform;
                  transition:transform \${dur}ms cubic-bezier(.22,1,.36,1), opacity .35s ease;
                  filter:drop-shadow(0 2px 10px rgba(56,189,248,.95));
                }
                .pill {
                  position:fixed; left:0; top:0;
                  transform:translate(var(--px,102px),var(--py,100px));
                  transition:transform \${dur}ms cubic-bezier(.22,1,.36,1), opacity .25s ease;
                  background:rgba(10,14,22,.92); color:#f0f6ff;
                  border:1px solid rgba(56,189,248,.65); border-radius:999px;
                  padding:3px 10px; font:600 11px/1.35 system-ui,-apple-system,sans-serif;
                  white-space:nowrap; box-shadow:0 6px 18px rgba(0,0,0,.45);
                }
                .dot {
                  position:fixed; width:8px; height:8px; margin:-4px 0 0 -4px;
                  border-radius:50%; background:rgba(56,189,248,.65); pointer-events:none;
                  animation:flashTrail .45s ease-out forwards;
                }
                .ripple {
                  position:fixed; width:34px; height:34px; margin:-17px 0 0 -17px;
                  border:2.5px solid #38bdf8; border-radius:50%; pointer-events:none;
                  box-shadow:0 0 12px rgba(56,189,248,.55);
                  animation:flashRip .5s ease-out forwards;
                }
                @keyframes flashTrail { from { transform:scale(1); opacity:.7; } to { transform:scale(.2); opacity:0; } }
                @keyframes flashRip { from { transform:scale(.3); opacity:.95; } to { transform:scale(2); opacity:0; } }
              </style>
              <svg class="cur" viewBox="0 0 24 24" fill="none">
                <path d="M4 3l16 9.5-7 1.8-3.2 6.7L4 3z" fill="#38bdf8" stroke="#06090f" stroke-width="1.8" stroke-linejoin="round"/>
              </svg>
              <div class="pill" style="opacity:0"></div>
            \`;
            doc.documentElement.appendChild(host);
          }
          const sr = host.shadowRoot;
          const cur = sr.querySelector('.cur');
          const pill = sr.querySelector('.pill');
          const prev = window.__flashCursorPos || { x: Math.round(window.innerWidth * 0.2), y: Math.round(window.innerHeight * 0.2) };

          // Spawn soft comet dots along movement path
          const dots = 4;
          for (let i = 1; i <= dots; i++) {
            const t = i / (dots + 1);
            setTimeout(() => {
              const d = doc.createElement('div');
              d.className = 'dot';
              d.style.left = Math.round(prev.x + (tx - prev.x) * t) + 'px';
              d.style.top = Math.round(prev.y + (ty - prev.y) * t) + 'px';
              sr.appendChild(d);
              setTimeout(() => d.remove(), 460);
            }, Math.round(dur * t * 0.7));
          }

          const text = label ? label.slice(0, 40) : '';
          if (text) {
            pill.textContent = text;
            pill.style.opacity = '1';
          }
          const pillW = Math.max(96, pill.offsetWidth || text.length * 7 + 24);
          const pillH = pill.offsetHeight || 24;
          const placePill = (x, y) => {
            const px = x + 22 + pillW > window.innerWidth - 12 ? Math.max(8, x - pillW - 10) : x + 22;
            const py = y + 20 + pillH > window.innerHeight - 12 ? Math.max(8, y - pillH - 8) : y + 20;
            return { px, py };
          };
          const prevPill = placePill(prev.x, prev.y);
          const nextPill = placePill(tx, ty);

          const durMs = Math.min(dur, 240);
          cur.style.opacity = '1';
          cur.style.transitionDuration = durMs + 'ms';
          pill.style.transitionDuration = durMs + 'ms';
          // Force initial position before moving on first spawn
          if (!window.__flashCursorPos) {
            cur.style.setProperty('--x', prev.x + 'px');
            cur.style.setProperty('--y', prev.y + 'px');
            pill.style.setProperty('--px', prevPill.px + 'px');
            pill.style.setProperty('--py', prevPill.py + 'px');
            void cur.offsetWidth;
          }
          cur.style.setProperty('--x', tx + 'px');
          cur.style.setProperty('--y', ty + 'px');
          pill.style.setProperty('--px', nextPill.px + 'px');
          pill.style.setProperty('--py', nextPill.py + 'px');
          window.__flashCursorPos = { x: tx, y: ty };
          if (doClick) {
            setTimeout(() => {
              const rip = doc.createElement('div');
              rip.className = 'ripple';
              rip.style.left = tx + 'px';
              rip.style.top = ty + 'px';
              sr.appendChild(rip);
              setTimeout(() => rip.remove(), 420);
            }, 35);
          }
          clearTimeout(host.__hideT);
          host.__hideT = setTimeout(() => {
            if (pill) pill.style.opacity = '0';
          }, 1600);
          clearTimeout(host.__fadeCurT);
          host.__fadeCurT = setTimeout(() => {
            if (cur) cur.style.opacity = '0.35';
          }, 4000);
          // Return immediately so CSS animation plays smoothly without blocking MCP speed
          return true;
        })(${JSON.stringify(CURSOR_ID)}, ${Math.round(target.x)}, ${Math.round(target.y)}, ${Boolean(target.click)}, ${JSON.stringify(target.label ?? '')}, ${dur})`,
        returnByValue: true,
        awaitPromise: false,
      },
      1200,
    )
    .catch(() => undefined);
}
