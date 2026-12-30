// Dynamic recorder content script injected ONLY while user records a workflow.
// Always redacts password, OTP, and card fields before emitting steps to the bridge.
(() => {
  if (window.__flashRecorderActive) return;
  window.__flashRecorderActive = true;

  function bestSelector(el) {
    if (!el || el.nodeType !== 1) return '';
    const testId = el.getAttribute('data-testid') || el.getAttribute('data-test');
    if (testId) return `[data-testid="${CSS.escape(testId)}"]`;
    const aria = el.getAttribute('aria-label');
    if (aria) return `[aria-label="${CSS.escape(aria)}"]`;
    if (el.id && !/^\d|:r|_r_/.test(el.id)) return `#${CSS.escape(el.id)}`;
    const name = el.getAttribute('name');
    if (name) return `${el.tagName.toLowerCase()}[name="${CSS.escape(name)}"]`;
    const parts = [];
    let cur = el;
    for (let i = 0; i < 4 && cur && cur.nodeType === 1; i++) {
      let seg = cur.tagName.toLowerCase();
      if (cur.id && !/^\d|:r|_r_/.test(cur.id)) {
        parts.unshift(`#${CSS.escape(cur.id)}`);
        break;
      }
      const parent = cur.parentElement;
      if (parent) {
        const same = Array.from(parent.children).filter((c) => c.tagName === cur.tagName);
        if (same.length > 1) seg += `:nth-of-type(${same.indexOf(cur) + 1})`;
      }
      parts.unshift(seg);
      cur = parent;
    }
    return parts.join(' > ');
  }

  function isSensitive(el) {
    const type = (el.getAttribute('type') || '').toLowerCase();
    const ac = (el.getAttribute('autocomplete') || '').toLowerCase();
    const name = (el.getAttribute('name') || '').toLowerCase();
    return (
      type === 'password' ||
      ac.includes('password') ||
      ac.includes('cc-') ||
      ac.includes('one-time-code') ||
      /pass|pwd|otp|token|secret|cvv|card/.test(name)
    );
  }

  function emit(step) {
    try {
      chrome.runtime.sendMessage({ type: 'recorder-step', step: { ...step, url: location.href, ts: Date.now() } });
    } catch {
      // ignore detached worker
    }
  }

  const onClick = (ev) => {
    const el = ev.target?.closest?.('a, button, input[type="submit"], input[type="checkbox"], input[type="radio"], [role="button"], [role="link"]');
    if (!el) return;
    const tag = el.tagName.toLowerCase();
    if (tag === 'input' && (el.type === 'text' || el.type === 'email' || el.type === 'password' || el.type === 'search')) return;
    emit({ op: 'click', target: bestSelector(el), label: (el.innerText || el.getAttribute('aria-label') || '').trim().slice(0, 40) });
  };

  const onChange = (ev) => {
    const el = ev.target;
    if (!el || el.nodeType !== 1) return;
    const tag = el.tagName.toLowerCase();
    if (tag === 'select') {
      emit({ op: 'select', target: bestSelector(el), value: el.value });
      return;
    }
    if (tag === 'input' || tag === 'textarea') {
      const sensitive = isSensitive(el);
      const placeholder = sensitive
        ? (el.getAttribute('autocomplete') || '').toLowerCase().includes('one-time-code')
          ? '{{otp}}'
          : '{{password}}'
        : el.value;
      emit({ op: 'fill', target: bestSelector(el), value: placeholder, redacted: sensitive });
    }
  };

  const onKeyDown = (ev) => {
    if (ev.key === 'Enter' && ev.target && ['INPUT', 'TEXTAREA'].includes(ev.target.tagName)) {
      emit({ op: 'press', target: bestSelector(ev.target), key: 'Enter' });
    }
  };

  document.addEventListener('click', onClick, true);
  document.addEventListener('change', onChange, true);
  document.addEventListener('keydown', onKeyDown, true);

  window.__flashRecorderStop = () => {
    document.removeEventListener('click', onClick, true);
    document.removeEventListener('change', onChange, true);
    document.removeEventListener('keydown', onKeyDown, true);
    window.__flashRecorderActive = false;
    delete window.__flashRecorderStop;
  };
})();
