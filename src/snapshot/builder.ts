import type { SnapshotMode } from '../config/schema.js';
import type { FlashTab } from '../engine/tab.js';
import { FlashError } from '../utils/errors.js';
import { estimateTokens, normalizeWs } from '../utils/tokens.js';
import { formatSnapshot } from './formatter.js';
import type { Rect, SnapshotNode, SnapshotResult, ViewportInfo } from './types.js';
import { extractMarkdownInPage } from '../extract/extractor.js';
import { DETECT_HIDDEN_ADVERSARIAL_JS, wrapUntrustedContent } from '../security/sanitizer.js';
import { applyTokenBudget, collapseRepeatedNodes } from './budget.js';

export interface SnapshotOptions {
  mode?: SnapshotMode;
  viewportOnly?: boolean;
  selector?: string;
  frame?: string;
  maxNodes?: number;
  maxChars?: number;
  tokenBudget?: number;
  collapseRepeats?: boolean;
  includeShadowDom?: boolean;
  includeIframes?: boolean;
  includeOOPIFs?: boolean;
  includeUrls?: boolean;
  includeCursorHints?: boolean;
  sanitizePromptInjection?: boolean;
  wrapUntrusted?: boolean;
}

interface RawAXNode {
  nodeId: string;
  ignored?: boolean;
  role?: { value?: string };
  name?: { value?: string };
  description?: { value?: string };
  value?: { value?: unknown };
  properties?: Array<{ name: string; value?: { value?: unknown } }>;
  parentId?: string;
  childIds?: string[];
  backendDOMNodeId?: number;
}

interface DomMeta {
  tag: string;
  id?: string;
  testId?: string;
  href?: string;
  placeholder?: string;
  inputType?: string;
  value?: string;
  bounds?: Rect;
  cursorPointer?: boolean;
  ariaLabel?: string;
  visible: boolean;
}

const INTERACTIVE_ROLES = new Set([
  'button',
  'link',
  'textbox',
  'searchbox',
  'combobox',
  'listbox',
  'option',
  'checkbox',
  'radio',
  'switch',
  'slider',
  'spinbutton',
  'tab',
  'menuitem',
  'menuitemcheckbox',
  'menuitemradio',
  'treeitem',
  'disclosuretriangle',
  'summary',
]);

const STRUCTURAL_ROLES = new Set([
  'heading',
  'navigation',
  'main',
  'banner',
  'contentinfo',
  'complementary',
  'form',
  'region',
  'dialog',
  'alertdialog',
  'alert',
  'status',
  'log',
  'marquee',
  'timer',
  'progressbar',
  'tablist',
  'toolbar',
  'table',
  'row',
  'columnheader',
  'rowheader',
  'img',
  'figure',
  'list',
  'article',
]);

const SKIP_CONTAINER_ROLES = new Set(['none', 'presentation', 'generic', 'inlinetextbox', 'linebreak', 'rootwebarea', 'webarea']);

const INTERACTIVE_TAGS = new Set(['a', 'button', 'input', 'select', 'textarea', 'summary']);

export async function captureSnapshot(
  tab: FlashTab,
  options: SnapshotOptions = {},
  defaults: {
    mode: SnapshotMode;
    maxNodes: number;
    maxChars: number;
    tokenBudget?: number;
    collapseRepeats?: boolean;
    viewportOnly: boolean;
    includeIframes: boolean;
    includeOOPIFs?: boolean;
    includeShadowDom: boolean;
    includeCursorHints: boolean;
    includeUrls: boolean;
    sanitizePromptInjection?: boolean;
    wrapUntrusted?: boolean;
  },
): Promise<SnapshotResult> {
  const start = performance.now();
  const mode = options.mode ?? defaults.mode;
  const maxNodes = options.maxNodes ?? defaults.maxNodes;
  const maxChars = options.maxChars ?? defaults.maxChars;
  const tokenBudget = options.tokenBudget ?? defaults.tokenBudget ?? 0;
  const collapseRepeats = options.collapseRepeats ?? defaults.collapseRepeats ?? false;
  const viewportOnly = options.viewportOnly ?? defaults.viewportOnly;
  const includeIframes = options.includeIframes ?? defaults.includeIframes;
  const includeOOPIFs = options.includeOOPIFs ?? defaults.includeOOPIFs ?? true;
  const includeUrls = options.includeUrls ?? defaults.includeUrls;
  const includeCursorHints = options.includeCursorHints ?? defaults.includeCursorHints;
  const sanitizePI = options.sanitizePromptInjection ?? defaults.sanitizePromptInjection ?? false;
  const wrapUntrusted = options.wrapUntrusted ?? defaults.wrapUntrusted ?? false;

  // Markdown mode extracts clean readable page text directly in a single eval.
  if (mode === 'markdown') {
    const [md, vp, pageInfo] = await Promise.all([
      extractMarkdownInPage(tab, options.selector),
      readViewportInfo(tab),
      readPageTitleUrl(tab),
    ]);
    tab.url = pageInfo.url || tab.url;
    tab.title = pageInfo.title;
    const captureMs = Math.round((performance.now() - start) * 10) / 10;
    const result: SnapshotResult = {
      url: tab.url,
      title: tab.title,
      mode,
      timestamp: Date.now(),
      captureMs,
      viewport: vp,
      nodes: [],
      markdown: md,
      rawNodeCount: 0,
      truncated: md.length > maxChars,
      frameCount: 1,
      formatted: '',
      approxTokens: 0,
    };
    result.formatted = formatSnapshot(result, { maxChars, includeUrls });
    if (sanitizePI || wrapUntrusted) {
      const wrapped = wrapUntrustedContent(result.formatted, tab.url, {
        wrap: wrapUntrusted,
        stripInjections: sanitizePI,
      });
      result.formatted = wrapped.text;
      result.sanitization = wrapped.report;
    }
    result.approxTokens = estimateTokens(result.formatted);
    return result;
  }

  // Optional selector scoping: resolve backendNodeId so we prune to that subtree
  let scopeBackendId: number | undefined;
  if (options.selector) {
    const doc = await tab.session.send<{ root: { nodeId: number } }>('DOM.getDocument', { depth: 0 });
    const q = await tab.session.send<{ nodeId: number }>('DOM.querySelector', {
      nodeId: doc.root.nodeId,
      selector: options.selector,
    });
    if (!q.nodeId) {
      throw new FlashError('ELEMENT_NOT_FOUND', `Snapshot selector not found: ${options.selector}`);
    }
    const desc = await tab.session.send<{ node: { backendNodeId: number } }>('DOM.describeNode', { nodeId: q.nodeId });
    scopeBackendId = desc.node.backendNodeId;
  }

  // Parallel CDP capture: AXTree + DOMSnapshot + Viewport + FrameTree + hidden-injection scan
  const [axRes, domSnapRes, viewport, frameTreeRes, pageInfo, advScan] = await Promise.all([
    tab.session.send<{ nodes: RawAXNode[] }>('Accessibility.getFullAXTree', options.frame ? { frameId: options.frame } : undefined),
    tab.session
      .send<Record<string, unknown>>('DOMSnapshot.captureSnapshot', {
        computedStyles: includeCursorHints ? ['cursor', 'display', 'visibility'] : ['display', 'visibility'],
        includeDOMRects: true,
        includePaintOrder: false,
      })
      .catch(() => null),
    readViewportInfo(tab),
    includeIframes
      ? tab.session
          .send<{ frameTree: FrameTreeNode }>('Page.getFrameTree')
          .catch(() => null)
      : Promise.resolve(null),
    readPageTitleUrl(tab),
    sanitizePI
      ? tab.session
          .send<{ result?: { value?: { count: number; keys: string[] } } }>('Runtime.evaluate', {
            expression: DETECT_HIDDEN_ADVERSARIAL_JS,
            returnByValue: true,
          })
          .then((r) => r.result?.value ?? null)
          .catch(() => null)
      : Promise.resolve(null),
  ]);

  tab.url = pageInfo.url || tab.url;
  tab.title = pageInfo.title;

  const domMetaMap = domSnapRes ? parseDomSnapshot(domSnapRes, viewport) : new Map<number, DomMeta>();

  // If multiple same-origin child frames exist and user didn't scope to a single frame, fetch their AX trees in parallel
  const childFrames: FrameTreeNode[] = [];
  if (includeIframes && !options.frame && frameTreeRes?.frameTree) {
    collectChildFrames(frameTreeRes.frameTree, childFrames);
  }

  const allFramesAX: Array<{ frameId?: string; frameName?: string; sessionId?: string; nodes: RawAXNode[] }> = [
    { frameId: options.frame ?? tab.mainFrameId, sessionId: undefined, nodes: axRes.nodes ?? [] },
  ];

  if (childFrames.length > 0) {
    const childResults = await Promise.all(
      childFrames.slice(0, 8).map(async (f) => {
        try {
          const res = await tab.session.send<{ nodes: RawAXNode[] }>('Accessibility.getFullAXTree', {
            frameId: f.frame.id,
          });
          return {
            frameId: f.frame.id,
            frameName: f.frame.name || f.frame.url,
            sessionId: undefined,
            nodes: res.nodes ?? [],
          };
        } catch {
          return null;
        }
      }),
    );
    for (const r of childResults) {
      if (r && r.nodes.length > 0) allFramesAX.push(r);
    }
  }

  // Cross-origin iframes (OOPIFs) attached via Target.setAutoAttach
  let oopifCount = 0;
  if (includeOOPIFs && !options.frame && tab.childSessions.size > 0) {
    const oopifResults = await Promise.all(
      Array.from(tab.childSessions.values())
        .slice(0, 8)
        .map(async (child) => {
          try {
            const res = await child.session.send<{ nodes: RawAXNode[] }>('Accessibility.getFullAXTree', undefined, 3000);
            return {
              frameId: child.targetId,
              frameName: `oopif:${child.url || child.targetId.slice(0, 6)}`,
              sessionId: child.sessionId,
              nodes: res.nodes ?? [],
            };
          } catch {
            return null;
          }
        }),
    );
    for (const r of oopifResults) {
      if (r && r.nodes.length > 0) {
        allFramesAX.push(r);
        oopifCount += 1;
      }
    }
  }

  const roleCounters = new Map<string, number>();
  const builtNodes: SnapshotNode[] = [];
  let rawNodeCount = 0;

  for (const frameData of allFramesAX) {
    rawNodeCount += frameData.nodes.length;
    const nodesById = new Map<string, RawAXNode>();
    for (const n of frameData.nodes) nodesById.set(n.nodeId, n);

    const roots = frameData.nodes.filter((n) => !n.parentId || !nodesById.has(n.parentId));
    let startRoots = roots;

    if (scopeBackendId !== undefined && frameData.frameId === (options.frame ?? tab.mainFrameId)) {
      const target = frameData.nodes.find((n) => n.backendDOMNodeId === scopeBackendId);
      if (target) startRoots = [target];
    }

    const walk = (raw: RawAXNode, depth: number, insideInteractive: boolean, insideNamedBlock = false): void => {
      if (builtNodes.length >= maxNodes) return;
      const role = String(raw.role?.value ?? '').toLowerCase();
      const name = normalizeWs(String(raw.name?.value ?? ''));
      const val = raw.value?.value !== undefined ? normalizeWs(String(raw.value.value)) : '';
      const meta = raw.backendDOMNodeId ? domMetaMap.get(raw.backendDOMNodeId) : undefined;
      const tag = meta?.tag;
      const states = extractStates(raw);
      const isInteractive =
        !raw.ignored &&
        !insideInteractive &&
        role !== 'statictext' &&
        role !== 'inlinetextbox' &&
        (INTERACTIVE_ROLES.has(role) ||
          (tag !== undefined && INTERACTIVE_TAGS.has(tag) && role !== 'generic') ||
          Boolean(meta?.cursorPointer && (name || val) && !STRUCTURAL_ROLES.has(role)));

      const bounds = meta?.bounds;
      const inViewport = bounds
        ? bounds.x + bounds.width >= 0 &&
          bounds.y + bounds.height >= 0 &&
          bounds.x <= viewport.width &&
          bounds.y <= viewport.height
        : true;

      let emit = false;
      if (!raw.ignored) {
        if (isInteractive) {
          emit = true;
        } else if (mode === 'interactive') {
          emit = false;
        } else if (mode === 'a11y') {
          emit = Boolean(
            STRUCTURAL_ROLES.has(role) ||
              role === 'label' ||
              role === 'group' ||
              role === 'descriptionlist' ||
              (name && !SKIP_CONTAINER_ROLES.has(role)),
          );
        } else if (mode === 'full') {
          emit =
            !SKIP_CONTAINER_ROLES.has(role) &&
            (STRUCTURAL_ROLES.has(role) ||
              Boolean(name) ||
              Boolean(val) ||
              states.length > 0 ||
              role === 'statictext' ||
              role === 'paragraph' ||
              role === 'cell');
          // Avoid duplicate staticText directly under an emitted interactive element or named heading/paragraph
          if ((insideInteractive || insideNamedBlock) && role === 'statictext') emit = false;
        } else {
          // compact (default) & json
          if (STRUCTURAL_ROLES.has(role) && (name || role === 'dialog' || role === 'alert' || role === 'alertdialog')) {
            emit = true;
          } else if (role === 'statictext' && name && !insideInteractive && !insideNamedBlock && name.length >= 2) {
            emit = true;
          } else if (role === 'paragraph' && name && !insideInteractive) {
            emit = true;
          } else if (role === 'cell' && name && !insideInteractive) {
            emit = true;
          } else if (role === 'generic' && name && !insideInteractive && !insideNamedBlock && raw.childIds?.length === 0) {
            emit = true;
          }
        }
      }

      if (emit && viewportOnly && bounds && !inViewport) {
        emit = false;
      }

      if (emit && meta && !meta.visible && !isInteractive) {
        emit = false;
      }

      // Skip redundant staticText children if parent already holds the same label in compact mode
      let nextDepth = depth;
      if (emit) {
        const displayName = name || meta?.ariaLabel || '';
        const textVal = role === 'statictext' || role === 'paragraph' || role === 'cell' ? displayName : undefined;
        let ref: string | undefined;

        if (isInteractive && raw.backendDOMNodeId) {
          const counterKey = `${frameData.frameId ?? 'main'}|${role}|${displayName}`;
          const nthOfRole = roleCounters.get(counterKey) ?? 0;
          roleCounters.set(counterKey, nthOfRole + 1);

          ref = tab.refs.assign({
            backendDOMNodeId: raw.backendDOMNodeId,
            frameId: frameData.frameId,
            sessionId: frameData.sessionId,
            interactive: true,
            bounds,
            fingerprint: {
              role,
              name: displayName,
              tag: tag ?? role,
              id: meta?.id,
              testId: meta?.testId,
              inputType: meta?.inputType,
              placeholder: meta?.placeholder,
              href: meta?.href,
              frameId: frameData.frameId,
              nthOfRole,
            },
          });
        }

        const effectiveValue = val || meta?.value || undefined;
        const levelProp = raw.properties?.find((p) => p.name === 'level')?.value?.value;
        const level = typeof levelProp === 'number' ? levelProp : undefined;

        // Avoid emitting exact duplicate consecutive text nodes (e.g. <h3>Title</h3> -> StaticText "Title", or <p>Hello</p> -> StaticText "Hello")
        const prev = builtNodes[builtNodes.length - 1];
        const isExactDupText =
          prev &&
          !isInteractive &&
          (role === 'statictext' || role === 'paragraph') &&
          Boolean(displayName) &&
          prev.name === displayName &&
          prev.frameId === frameData.frameId;

        if (!isExactDupText) {
          const signature = [
            role,
            displayName.slice(0, 120),
            effectiveValue ?? '',
            meta?.href ?? '',
            states.join(','),
            level ?? '',
          ].join('|');

          builtNodes.push({
            ref,
            backendDOMNodeId: raw.backendDOMNodeId,
            sessionId: frameData.sessionId,
            role,
            name: displayName.slice(0, mode === 'full' ? 400 : 180),
            tag,
            value: effectiveValue ? effectiveValue.slice(0, 160) : undefined,
            text: textVal ? textVal.slice(0, mode === 'full' ? 400 : 200) : undefined,
            href: meta?.href,
            placeholder: meta?.placeholder,
            inputType: meta?.inputType,
            level,
            depth,
            interactive: isInteractive,
            states,
            bounds,
            inViewport,
            frameId: frameData.frameId,
            frameName: frameData.frameName,
            cursorPointer: meta?.cursorPointer,
            childrenCount: raw.childIds?.length,
            signature,
          });
          nextDepth = depth + 1;
        }
      }

      if (raw.childIds && raw.childIds.length > 0 && builtNodes.length < maxNodes) {
        const nextInsideInteractive =
          insideInteractive || (isInteractive && role !== 'listbox' && role !== 'tablist' && role !== 'form');
        const nextInsideNamed =
          insideNamedBlock ||
          ((role === 'heading' || role === 'paragraph' || role === 'cell' || role === 'columnheader' || role === 'rowheader') &&
            Boolean(name));
        for (const cid of raw.childIds) {
          const child = nodesById.get(cid);
          if (child) {
            walk(child, nextDepth, nextInsideInteractive, nextInsideNamed);
          }
          if (builtNodes.length >= maxNodes) break;
        }
      }
    };

    for (const r of startRoots) {
      walk(r, 0, false);
    }
  }

  let finalNodes = builtNodes;
  let hiddenRemoved = 0;

  // Filter out visually hidden adversarial prompt-injection nodes detected in-page
  if (sanitizePI && advScan && advScan.keys.length > 0) {
    const beforeLen = finalNodes.length;
    finalNodes = finalNodes.filter((n) => {
      if (n.interactive) return true;
      const lower = (n.name || '').toLowerCase();
      return !advScan.keys.some((k) => k && lower.includes(k));
    });
    hiddenRemoved = Math.max(advScan.count, beforeLen - finalNodes.length);
  }

  let collapsedCount = 0;
  if (collapseRepeats && (mode === 'compact' || mode === 'interactive')) {
    const c = collapseRepeatedNodes(finalNodes);
    finalNodes = c.nodes;
    collapsedCount = c.collapsedCount;
  }

  let budgetDropped = 0;
  if (tokenBudget > 0 && mode !== 'json') {
    const b = applyTokenBudget(finalNodes, tokenBudget);
    finalNodes = b.nodes;
    budgetDropped = b.droppedCount;
  }

  const truncated = builtNodes.length >= maxNodes || budgetDropped > 0;
  const captureMs = Math.round((performance.now() - start) * 10) / 10;

  const result: SnapshotResult = {
    url: tab.url,
    title: tab.title,
    mode,
    timestamp: Date.now(),
    captureMs,
    viewport,
    nodes: finalNodes,
    rawNodeCount,
    truncated,
    ...(collapsedCount > 0 ? { collapsedCount } : {}),
    ...(budgetDropped > 0 ? { budgetDropped } : {}),
    ...(oopifCount > 0 ? { oopifCount } : {}),
    frameCount: allFramesAX.length,
    formatted: '',
    approxTokens: 0,
  };

  let formatted = formatSnapshot(result, { maxChars, includeUrls });
  if (sanitizePI || wrapUntrusted || hiddenRemoved > 0) {
    const wrapped = wrapUntrustedContent(formatted, tab.url, {
      wrap: wrapUntrusted,
      stripInjections: sanitizePI,
      hiddenNodesRemoved: hiddenRemoved,
    });
    formatted = wrapped.text;
    result.sanitization = wrapped.report;
  }
  result.formatted = formatted;
  result.approxTokens = estimateTokens(result.formatted);
  return result;
}

interface FrameTreeNode {
  frame: { id: string; url: string; name?: string; parentId?: string };
  childFrames?: FrameTreeNode[];
}

function collectChildFrames(node: FrameTreeNode, out: FrameTreeNode[]): void {
  if (!node.childFrames) return;
  for (const child of node.childFrames) {
    out.push(child);
    collectChildFrames(child, out);
  }
}

function extractStates(raw: RawAXNode): string[] {
  const states: string[] = [];
  if (!raw.properties) return states;
  for (const p of raw.properties) {
    const val = p.value?.value;
    switch (p.name) {
      case 'focused':
        if (val === true) states.push('focused');
        break;
      case 'disabled':
        if (val === true) states.push('disabled');
        break;
      case 'checked':
        if (val === 'true' || val === true) states.push('checked');
        else if (val === 'mixed') states.push('mixed');
        break;
      case 'selected':
        if (val === true) states.push('selected');
        break;
      case 'expanded':
        if (val === true) states.push('expanded');
        else if (val === false) states.push('collapsed');
        break;
      case 'required':
        if (val === true) states.push('required');
        break;
      case 'readonly':
        if (val === true) states.push('readonly');
        break;
      case 'invalid':
        if (val && val !== 'false') states.push('invalid');
        break;
      case 'pressed':
        if (val === 'true' || val === true) states.push('pressed');
        break;
      default:
        break;
    }
  }
  return states;
}

function parseDomSnapshot(snap: Record<string, unknown>, viewport: ViewportInfo): Map<number, DomMeta> {
  const map = new Map<number, DomMeta>();
  const strings = (snap.strings as string[]) ?? [];
  const docs = (snap.documents as Array<Record<string, unknown>>) ?? [];

  for (const doc of docs) {
    const nodes = doc.nodes as {
      nodeName?: number[];
      backendNodeId?: number[];
      attributes?: number[][];
      inputValue?: { index?: number[]; value?: number[] };
      isClickable?: { index?: number[] };
    };
    const layout = doc.layout as {
      nodeIndex?: number[];
      bounds?: number[][];
      styles?: number[][];
    };
    if (!nodes?.backendNodeId) continue;

    const str = (idx: number | undefined): string => (idx !== undefined && idx >= 0 && idx < strings.length ? strings[idx] : '');

    // Build layout index -> { bounds, styles }
    const layoutByNodeIdx = new Map<number, { bounds?: Rect; visible: boolean; cursorPointer: boolean }>();
    if (layout?.nodeIndex) {
      for (let li = 0; li < layout.nodeIndex.length; li++) {
        const nodeIdx = layout.nodeIndex[li];
        const b = layout.bounds?.[li];
        const st = layout.styles?.[li];
        let visible = true;
        let cursorPointer = false;
        if (st) {
          for (const si of st) {
            const val = str(si);
            if (val === 'none' || val === 'hidden') visible = false;
            if (val === 'pointer') cursorPointer = true;
          }
        }
        const bounds: Rect | undefined =
          b && b.length === 4
            ? {
                x: Math.round(b[0] - viewport.scrollX),
                y: Math.round(b[1] - viewport.scrollY),
                width: Math.round(b[2]),
                height: Math.round(b[3]),
              }
            : undefined;
        if (bounds && bounds.width === 0 && bounds.height === 0) {
          visible = false;
        }
        layoutByNodeIdx.set(nodeIdx, { bounds, visible, cursorPointer });
      }
    }

    const inputValues = new Map<number, string>();
    if (nodes.inputValue?.index && nodes.inputValue.value) {
      for (let k = 0; k < nodes.inputValue.index.length; k++) {
        inputValues.set(nodes.inputValue.index[k], str(nodes.inputValue.value[k]));
      }
    }

    const clickable = new Set<number>(nodes.isClickable?.index ?? []);

    for (let i = 0; i < nodes.backendNodeId.length; i++) {
      const backendId = nodes.backendNodeId[i];
      if (!backendId) continue;
      const tag = str(nodes.nodeName?.[i]).toLowerCase();
      const attrArr = nodes.attributes?.[i] ?? [];
      let id: string | undefined;
      let testId: string | undefined;
      let href: string | undefined;
      let placeholder: string | undefined;
      let inputType: string | undefined;
      let ariaLabel: string | undefined;

      for (let a = 0; a + 1 < attrArr.length; a += 2) {
        const k = str(attrArr[a]).toLowerCase();
        const v = str(attrArr[a + 1]);
        if (k === 'id' && v) id = v;
        else if ((k === 'data-testid' || k === 'data-test' || k === 'data-cy') && v) testId = v;
        else if (k === 'href' && v) href = v;
        else if (k === 'placeholder' && v) placeholder = v;
        else if (k === 'type' && v) inputType = v;
        else if (k === 'aria-label' && v) ariaLabel = v;
      }

      const l = layoutByNodeIdx.get(i);
      map.set(backendId, {
        tag,
        id,
        testId,
        href,
        placeholder,
        inputType,
        value: inputValues.get(i),
        bounds: l?.bounds,
        cursorPointer: Boolean(l?.cursorPointer || clickable.has(i)),
        ariaLabel,
        visible: l ? l.visible : true,
      });
    }
  }

  return map;
}

async function readViewportInfo(tab: FlashTab): Promise<ViewportInfo> {
  try {
    const res = await tab.session.send<{ result: { value?: ViewportInfo } }>('Runtime.evaluate', {
      expression: `({
        width: window.innerWidth || 1280,
        height: window.innerHeight || 800,
        scrollX: Math.round(window.scrollX || 0),
        scrollY: Math.round(window.scrollY || 0),
        scrollHeight: Math.round(document.documentElement ? document.documentElement.scrollHeight : 0),
        readyState: document.readyState || 'complete'
      })`,
      returnByValue: true,
    });
    return (
      res.result?.value ?? {
        width: 1280,
        height: 800,
        scrollX: 0,
        scrollY: 0,
        scrollHeight: 800,
        readyState: 'complete',
      }
    );
  } catch {
    return { width: 1280, height: 800, scrollX: 0, scrollY: 0, scrollHeight: 800, readyState: 'unknown' };
  }
}

async function readPageTitleUrl(tab: FlashTab): Promise<{ url: string; title: string }> {
  try {
    const res = await tab.session.send<{ result: { value?: { url: string; title: string } } }>('Runtime.evaluate', {
      expression: `({ url: location.href, title: document.title })`,
      returnByValue: true,
    });
    return res.result?.value ?? { url: tab.url, title: tab.title };
  } catch {
    return { url: tab.url, title: tab.title };
  }
}
