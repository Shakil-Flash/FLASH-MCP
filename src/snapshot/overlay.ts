import type { FlashTab } from '../engine/tab.js';

const OVERLAY_ID = '__flash_mcp_overlay_root__';

/**
 * Temporarily injects crisp numbered `@eN` ref badges onto interactive elements
 * for visual grounding screenshots, returning a cleanup function.
 */
export async function injectAnnotationOverlay(tab: FlashTab, maxBadges = 80): Promise<() => Promise<void>> {
  const entries = tab.refs
    .getInteractiveWithBounds()
    .filter((e) => e.bounds && e.bounds.x + e.bounds.width > 0 && e.bounds.y + e.bounds.height > 0)
    .slice(0, maxBadges)
    .map((e) => ({
      ref: e.ref,
      x: e.bounds!.x,
      y: e.bounds!.y,
      w: e.bounds!.width,
      h: e.bounds!.height,
    }));

  if (entries.length === 0) {
    return async () => {};
  }

  await tab.session.send('Runtime.evaluate', {
    expression: `((id, items) => {
      const old = document.getElementById(id);
      if (old) old.remove();
      const host = document.createElement('div');
      host.id = id;
      host.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:2147483647;';
      const shadow = host.attachShadow({ mode: 'open' });
      const palette = ['#ff3b30','#007aff','#34c759','#ff9500','#af52de','#00c7be'];
      items.forEach((it, idx) => {
        if (it.x > window.innerWidth || it.y > window.innerHeight) return;
        const color = palette[idx % palette.length];
        const box = document.createElement('div');
        box.style.cssText = 'position:fixed;border:1.5px solid ' + color + ';border-radius:3px;box-sizing:border-box;left:' + it.x + 'px;top:' + it.y + 'px;width:' + it.w + 'px;height:' + it.h + 'px;';
        const badge = document.createElement('div');
        badge.textContent = it.ref;
        badge.style.cssText = 'position:fixed;left:' + Math.max(0, it.x) + 'px;top:' + Math.max(0, it.y - 16) + 'px;background:' + color + ';color:#fff;font:bold 11px/1 monospace;padding:2px 4px;border-radius:3px;box-shadow:0 1px 2px rgba(0,0,0,.35);';
        shadow.appendChild(box);
        shadow.appendChild(badge);
      });
      document.documentElement.appendChild(host);
    })(${JSON.stringify(OVERLAY_ID)}, ${JSON.stringify(entries)})`,
    returnByValue: true,
  });

  return async () => {
    await tab.session
      .send('Runtime.evaluate', {
        expression: `document.getElementById(${JSON.stringify(OVERLAY_ID)})?.remove()`,
      })
      .catch(() => undefined);
  };
}
