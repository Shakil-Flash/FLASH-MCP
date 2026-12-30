import { estimateTokens } from '../utils/tokens.js';
import type { SnapshotNode } from './types.js';

/**
 * Collapses long runs of consecutive same-role/same-depth items (e.g., 50 identical
 * product links or table cells) into 3 representative items + a summary marker.
 */
export function collapseRepeatedNodes(
  nodes: SnapshotNode[],
  minRunLength = 6,
  keepHead = 3,
): { nodes: SnapshotNode[]; collapsedCount: number } {
  if (nodes.length < minRunLength) return { nodes, collapsedCount: 0 };

  const out: SnapshotNode[] = [];
  let collapsedCount = 0;
  let i = 0;

  while (i < nodes.length) {
    const cur = nodes[i];
    // Never collapse form inputs, alerts, dialogs, or headings
    const collapsible =
      cur.role === 'link' || cur.role === 'listitem' || cur.role === 'statictext' || cur.role === 'paragraph' || cur.role === 'cell';

    if (!collapsible) {
      out.push(cur);
      i += 1;
      continue;
    }

    let j = i + 1;
    while (
      j < nodes.length &&
      nodes[j].role === cur.role &&
      nodes[j].depth === cur.depth &&
      nodes[j].frameId === cur.frameId &&
      !nodes[j].states.includes('focused')
    ) {
      j += 1;
    }

    const runLen = j - i;
    if (runLen >= minRunLength) {
      for (let k = i; k < i + keepHead; k++) out.push(nodes[k]);
      const omitted = runLen - keepHead - 1;
      if (omitted > 0) {
        collapsedCount += omitted;
        out.push({
          role: 'note',
          name: `... (+${omitted} more similar ${cur.role} items collapsed)`,
          depth: cur.depth,
          interactive: false,
          states: [],
          inViewport: cur.inViewport,
          frameId: cur.frameId,
          signature: `collapsed|${cur.role}|${omitted}`,
        });
      }
      out.push(nodes[j - 1]); // keep tail item for pagination awareness
      i = j;
    } else {
      out.push(cur);
      i += 1;
    }
  }

  return { nodes: out, collapsedCount };
}

function scoreNode(n: SnapshotNode): number {
  let score = 10;
  if (n.states.includes('focused')) score += 100;
  if (n.role === 'dialog' || n.role === 'alertdialog' || n.role === 'alert') score += 90;
  if (n.role === 'textbox' || n.role === 'searchbox' || n.role === 'combobox' || n.role === 'checkbox' || n.role === 'radio') {
    score += 75;
  }
  if (n.role === 'button') score += 65;
  if (n.role === 'heading') score += n.level === 1 ? 80 : 60;
  if (n.role === 'status') score += 55;
  if (n.role === 'link') score += 35;
  if (n.role === 'note') score += 40;
  if (n.inViewport) score += 25;
  if (n.states.includes('required') || n.states.includes('invalid')) score += 20;
  if (n.value) score += 15;
  if (n.depth <= 2) score += 10;
  return score;
}

/**
 * Selects the highest-priority nodes fitting strictly inside `tokenBudget`
 * while preserving original DOM reading order.
 */
export function applyTokenBudget(
  nodes: SnapshotNode[],
  tokenBudget: number,
  overheadTokens = 30,
): { nodes: SnapshotNode[]; droppedCount: number } {
  if (tokenBudget <= 0 || nodes.length === 0) return { nodes, droppedCount: 0 };

  const estFor = (n: SnapshotNode): number => {
    const line = `${n.ref ? `[${n.ref}] ` : ''}${n.role} "${n.name}"${n.value ? ` val="${n.value}"` : ''}${n.href ? ` -> ${n.href}` : ''}`;
    return estimateTokens(line) + 1;
  };

  const costs = nodes.map(estFor);
  const total = costs.reduce((s, c) => s + c, overheadTokens);
  if (total <= tokenBudget) return { nodes, droppedCount: 0 };

  const ranked = nodes
    .map((n, idx) => ({ idx, score: scoreNode(n), cost: costs[idx] }))
    .sort((a, b) => b.score - a.score || a.idx - b.idx);

  const selected = new Set<number>();
  let used = overheadTokens;
  for (const item of ranked) {
    if (used + item.cost <= tokenBudget) {
      selected.add(item.idx);
      used += item.cost;
    }
  }

  // Always emit at least the top 1 node if budget is extremely tight
  if (selected.size === 0 && ranked.length > 0) {
    selected.add(ranked[0].idx);
  }

  const kept = nodes.filter((_, idx) => selected.has(idx));
  return { nodes: kept, droppedCount: nodes.length - kept.length };
}

export interface FindNodesOptions {
  role?: string;
  interactiveOnly?: boolean;
  limit?: number;
}

export interface FindMatch {
  score: number;
  node: SnapshotNode;
}

/**
 * Fast fuzzy semantic search across AX+DOM snapshot nodes without dumping the
 * full page snapshot into LLM context.
 */
export function findNodes(
  nodes: SnapshotNode[],
  query: string,
  options: FindNodesOptions = {},
): FindMatch[] {
  const q = query.trim().toLowerCase();
  const terms = q.split(/\s+/).filter(Boolean);
  const roleFilter = options.role?.toLowerCase();
  const limit = options.limit ?? 15;

  const matches: FindMatch[] = [];
  for (const n of nodes) {
    if (options.interactiveOnly && !n.interactive) continue;
    if (roleFilter && n.role.toLowerCase() !== roleFilter) continue;

    if (terms.length === 0) {
      matches.push({ score: scoreNode(n), node: n });
      continue;
    }

    const hay = [n.ref ?? '', n.role, n.name, n.placeholder ?? '', n.value ?? '', n.href ?? '', n.text ?? '']
      .join(' ')
      .toLowerCase();

    let score = 0;
    const nameL = n.name.toLowerCase();
    if (nameL === q) score += 200;
    else if (nameL.includes(q)) score += 100;
    else if (hay.includes(q)) score += 60;

    let termHits = 0;
    for (const t of terms) {
      if (nameL.includes(t)) {
        score += 35;
        termHits += 1;
      } else if (hay.includes(t)) {
        score += 18;
        termHits += 1;
      }
    }

    if (termHits === 0) continue;
    if (termHits === terms.length) score += 40;
    if (n.interactive) score += 15;
    if (n.inViewport) score += 8;

    matches.push({ score, node: n });
  }

  matches.sort((a, b) => b.score - a.score);
  return matches.slice(0, limit);
}
