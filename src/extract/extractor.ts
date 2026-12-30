import type { FlashTab } from '../engine/tab.js';
import { FlashError } from '../utils/errors.js';

export type ExtractKind = 'markdown' | 'links' | 'tables' | 'forms' | 'meta' | 'schema' | 'text' | 'html';

export interface ExtractOptions {
  kind: ExtractKind;
  selector?: string;
  filter?: string;
  limit?: number;
  itemSelector?: string;
  fields?: Record<string, string>;
}

async function evalInTab<T>(tab: FlashTab, expression: string): Promise<T> {
  const res = await tab.session.send<{
    result?: { value?: T };
    exceptionDetails?: { text?: string; exception?: { description?: string } };
  }>('Runtime.evaluate', {
    expression,
    returnByValue: true,
    awaitPromise: true,
  });
  if (res.exceptionDetails) {
    throw new FlashError(
      'ACTION_FAILED',
      res.exceptionDetails.exception?.description ?? res.exceptionDetails.text ?? 'Extraction script failed',
    );
  }
  return res.result?.value as T;
}

export async function extractMarkdownInPage(tab: FlashTab, selector?: string): Promise<string> {
  const expr = `((sel) => {
    const root = sel ? document.querySelector(sel) : (document.querySelector('article, main, [role="main"]') || document.body);
    if (!root) return '';
    const SKIP = new Set(['SCRIPT','STYLE','NOSCRIPT','SVG','PATH','TEMPLATE','IFRAME','CANVAS']);
    const isHidden = (el) => {
      const st = getComputedStyle(el);
      return st.display === 'none' || st.visibility === 'hidden' || el.hidden || el.getAttribute('aria-hidden') === 'true';
    };
    const inline = (node) => {
      let out = '';
      for (const ch of node.childNodes) {
        if (ch.nodeType === 3) {
          out += ch.nodeValue.replace(/\\s+/g, ' ');
        } else if (ch.nodeType === 1) {
          const t = ch.tagName;
          if (SKIP.has(t) || isHidden(ch)) continue;
          if (t === 'BR') out += '\\n';
          else if (t === 'CODE') out += '\`' + ch.textContent.trim() + '\`';
          else if (t === 'STRONG' || t === 'B') out += '**' + inline(ch).trim() + '**';
          else if (t === 'EM' || t === 'I') out += '*' + inline(ch).trim() + '*';
          else if (t === 'A') {
            const label = inline(ch).trim() || ch.getAttribute('href') || '';
            const href = ch.getAttribute('href');
            out += href && !href.startsWith('javascript:') ? '[' + label + '](' + ch.href + ')' : label;
          } else {
            out += inline(ch);
          }
        }
      }
      return out;
    };
    const blocks = [];
    const walk = (el) => {
      for (const ch of el.childNodes) {
        if (ch.nodeType === 3) {
          const txt = ch.nodeValue.replace(/\\s+/g, ' ').trim();
          if (txt) blocks.push(txt);
          continue;
        }
        if (ch.nodeType !== 1) continue;
        const t = ch.tagName;
        if (SKIP.has(t) || isHidden(ch)) continue;
        if (/^H[1-6]$/.test(t)) {
          const lv = Number(t[1]);
          const txt = inline(ch).trim();
          if (txt) blocks.push('#'.repeat(lv) + ' ' + txt);
        } else if (t === 'P') {
          const txt = inline(ch).trim();
          if (txt) blocks.push(txt);
        } else if (t === 'PRE') {
          blocks.push('\`\`\`\\n' + ch.textContent.trim() + '\\n\`\`\`');
        } else if (t === 'BLOCKQUOTE') {
          const txt = inline(ch).trim();
          if (txt) blocks.push('> ' + txt.replace(/\\n/g, '\\n> '));
        } else if (t === 'LI') {
          const txt = inline(ch).trim();
          if (txt) blocks.push('- ' + txt);
        } else if (t === 'TABLE') {
          const rows = Array.from(ch.querySelectorAll('tr')).map((r) =>
            Array.from(r.querySelectorAll('th,td')).map((c) => c.innerText.replace(/\\s+/g, ' ').trim())
          ).filter((r) => r.length > 0);
          if (rows.length > 0) {
            blocks.push('| ' + rows[0].join(' | ') + ' |');
            blocks.push('| ' + rows[0].map(() => '---').join(' | ') + ' |');
            for (const row of rows.slice(1)) blocks.push('| ' + row.join(' | ') + ' |');
          }
        } else if (t === 'HR') {
          blocks.push('---');
        } else {
          walk(ch);
        }
      }
    };
    walk(root);
    return blocks.join('\\n\\n').replace(/\\n{3,}/g, '\\n\\n').trim();
  })(${JSON.stringify(selector ?? null)})`;
  return (await evalInTab<string>(tab, expr)) ?? '';
}

export async function extractData(tab: FlashTab, opts: ExtractOptions): Promise<unknown> {
  const limit = opts.limit ?? 200;
  switch (opts.kind) {
    case 'markdown':
      return extractMarkdownInPage(tab, opts.selector);

    case 'text':
      return evalInTab<string>(
        tab,
        `((sel) => {
          const el = sel ? document.querySelector(sel) : document.body;
          return el ? (el.innerText || '').trim() : '';
        })(${JSON.stringify(opts.selector ?? null)})`,
      );

    case 'html':
      return evalInTab<string>(
        tab,
        `((sel) => {
          const el = sel ? document.querySelector(sel) : document.documentElement;
          return el ? el.outerHTML : '';
        })(${JSON.stringify(opts.selector ?? null)})`,
      );

    case 'links':
      return evalInTab<Array<{ text: string; href: string; external: boolean }>>(
        tab,
        `((sel, filter, limit) => {
          const root = sel ? document.querySelector(sel) : document;
          if (!root) return [];
          const re = filter ? new RegExp(filter, 'i') : null;
          const seen = new Set();
          const out = [];
          for (const a of root.querySelectorAll('a[href]')) {
            const href = a.href;
            if (!href || seen.has(href)) continue;
            const text = (a.innerText || a.getAttribute('aria-label') || a.title || '').replace(/\\s+/g, ' ').trim();
            if (re && !re.test(href) && !re.test(text)) continue;
            seen.add(href);
            let external = false;
            try { external = new URL(href).origin !== location.origin; } catch {}
            out.push({ text, href, external });
            if (out.length >= limit) break;
          }
          return out;
        })(${JSON.stringify(opts.selector ?? null)}, ${JSON.stringify(opts.filter ?? null)}, ${limit})`,
      );

    case 'tables':
      return evalInTab<Array<{ caption?: string; headers: string[]; rows: string[][] }>>(
        tab,
        `((sel, limit) => {
          const root = sel ? document.querySelector(sel) : document;
          if (!root) return [];
          const tables = Array.from(root.querySelectorAll('table')).slice(0, limit);
          return tables.map((table) => {
            const caption = table.querySelector('caption')?.innerText?.trim();
            const allRows = Array.from(table.querySelectorAll('tr'));
            const headerRow = table.querySelector('thead tr') || allRows.find((r) => r.querySelector('th'));
            const headers = headerRow ? Array.from(headerRow.querySelectorAll('th,td')).map((c) => c.innerText.replace(/\\s+/g, ' ').trim()) : [];
            const bodyRows = allRows.filter((r) => r !== headerRow).map((r) =>
              Array.from(r.querySelectorAll('td,th')).map((c) => c.innerText.replace(/\\s+/g, ' ').trim())
            ).filter((r) => r.some(Boolean));
            return { ...(caption ? { caption } : {}), headers, rows: bodyRows };
          });
        })(${JSON.stringify(opts.selector ?? null)}, ${Math.min(limit, 50)})`,
      );

    case 'forms':
      return evalInTab<unknown[]>(
        tab,
        `((sel) => {
          const root = sel ? document.querySelector(sel) : document;
          if (!root) return [];
          return Array.from(root.querySelectorAll('form')).map((form, i) => {
            const fields = Array.from(form.querySelectorAll('input,select,textarea')).map((el) => {
              const id = el.id;
              const label = (id && document.querySelector('label[for="' + CSS.escape(id) + '"]')?.innerText?.trim()) ||
                el.closest('label')?.innerText?.replace(/\\s+/g, ' ').trim() ||
                el.getAttribute('aria-label') || '';
              return {
                tag: el.tagName.toLowerCase(),
                type: el.getAttribute('type') || undefined,
                name: el.getAttribute('name') || undefined,
                id: id || undefined,
                label: label || undefined,
                placeholder: el.getAttribute('placeholder') || undefined,
                required: el.required || false,
                value: el.value ?? '',
                checked: el.type === 'checkbox' || el.type === 'radio' ? el.checked : undefined,
                options: el.tagName === 'SELECT' ? Array.from(el.options).map((o) => ({ value: o.value, text: o.text, selected: o.selected })) : undefined,
              };
            });
            return { index: i, id: form.id || undefined, name: form.name || undefined, action: form.action || undefined, method: (form.method || 'get').toUpperCase(), fields };
          });
        })(${JSON.stringify(opts.selector ?? null)})`,
      );

    case 'meta':
      return evalInTab<Record<string, unknown>>(
        tab,
        `(() => {
          const meta = {};
          const og = {};
          const twitter = {};
          for (const m of document.querySelectorAll('meta')) {
            const name = m.getAttribute('name') || m.getAttribute('property') || '';
            const content = m.getAttribute('content') || '';
            if (!name) continue;
            if (name.startsWith('og:')) og[name.slice(3)] = content;
            else if (name.startsWith('twitter:')) twitter[name.slice(8)] = content;
            else meta[name] = content;
          }
          const jsonLd = Array.from(document.querySelectorAll('script[type="application/ld+json"]')).map((s) => {
            try { return JSON.parse(s.textContent || ''); } catch { return s.textContent?.slice(0, 500); }
          });
          return {
            title: document.title,
            url: location.href,
            canonical: document.querySelector('link[rel="canonical"]')?.getAttribute('href') || undefined,
            lang: document.documentElement.lang || undefined,
            meta,
            og,
            twitter,
            jsonLd,
          };
        })()`,
      );

    case 'schema': {
      if (!opts.fields || Object.keys(opts.fields).length === 0) {
        throw new FlashError('INVALID_INPUT', 'schema extraction requires a non-empty `fields` map');
      }
      return evalInTab<unknown>(
        tab,
        `((itemSel, fields, limit) => {
          const readField = (scope, spec) => {
            let sel = spec;
            let attr = null;
            const atIdx = spec.lastIndexOf('@');
            if (atIdx > 0) {
              sel = spec.slice(0, atIdx).trim();
              attr = spec.slice(atIdx + 1).trim();
            } else if (spec.startsWith('@')) {
              sel = '';
              attr = spec.slice(1).trim();
            }
            const el = sel ? scope.querySelector(sel) : scope;
            if (!el) return null;
            if (attr) return el.getAttribute(attr) ?? el[attr] ?? null;
            return (el.innerText ?? el.textContent ?? '').replace(/\\s+/g, ' ').trim();
          };
          if (itemSel) {
            return Array.from(document.querySelectorAll(itemSel)).slice(0, limit).map((el) => {
              const obj = {};
              for (const [k, spec] of Object.entries(fields)) obj[k] = readField(el, spec);
              return obj;
            });
          }
          const obj = {};
          for (const [k, spec] of Object.entries(fields)) obj[k] = readField(document, spec);
          return obj;
        })(${JSON.stringify(opts.itemSelector ?? null)}, ${JSON.stringify(opts.fields)}, ${limit})`,
      );
    }
  }
}
