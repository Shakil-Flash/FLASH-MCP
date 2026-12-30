import { estimateTokens, savingsPercent } from '../utils/tokens.js';
import type { SnapshotDiffEntry, SnapshotDiffResult, SnapshotNode, SnapshotResult } from './types.js';

function nodeKey(n: SnapshotNode): string {
  if (n.ref) return `ref:${n.ref}`;
  return `txt:${n.frameId ?? 'main'}|${n.role}|${n.name.slice(0, 60)}`;
}

function summarizeNode(n: SnapshotNode): string {
  const parts: string[] = [n.role];
  if (n.name) parts.push(`"${n.name.slice(0, 80)}"`);
  if (n.value !== undefined && n.value !== '') parts.push(`val="${n.value.slice(0, 80)}"`);
  if (n.states.length > 0) parts.push(`[${n.states.join(',')}]`);
  if (n.href) parts.push(`-> ${n.href.slice(0, 80)}`);
  return parts.join(' ');
}

export function diffSnapshots(prev: SnapshotResult, next: SnapshotResult): SnapshotDiffResult {
  const prevMap = new Map<string, SnapshotNode>();
  const nextMap = new Map<string, SnapshotNode>();

  for (const n of prev.nodes) {
    const k = nodeKey(n);
    if (!prevMap.has(k)) prevMap.set(k, n);
  }
  for (const n of next.nodes) {
    const k = nodeKey(n);
    if (!nextMap.has(k)) nextMap.set(k, n);
  }

  const added: SnapshotDiffEntry[] = [];
  const removed: SnapshotDiffEntry[] = [];
  const changed: SnapshotDiffEntry[] = [];

  for (const [k, n] of nextMap) {
    const old = prevMap.get(k);
    if (!old) {
      added.push({
        kind: 'added',
        ref: n.ref,
        role: n.role,
        name: n.name,
        after: summarizeNode(n),
        node: n,
      });
    } else if (old.signature !== n.signature) {
      changed.push({
        kind: 'changed',
        ref: n.ref,
        role: n.role,
        name: n.name,
        before: summarizeNode(old),
        after: summarizeNode(n),
        node: n,
      });
    }
  }

  for (const [k, old] of prevMap) {
    if (!nextMap.has(k)) {
      removed.push({
        kind: 'removed',
        ref: old.ref,
        role: old.role,
        name: old.name,
        before: summarizeNode(old),
        node: old,
      });
    }
  }

  const urlChanged = prev.url !== next.url;
  const titleChanged = prev.title !== next.title;

  const lines: string[] = [];
  if (urlChanged) lines.push(`URL: ${prev.url} -> ${next.url}`);
  if (titleChanged) lines.push(`Title: "${prev.title}" -> "${next.title}"`);

  if (!urlChanged && !titleChanged && added.length === 0 && removed.length === 0 && changed.length === 0) {
    lines.push('No DOM/accessibility changes detected.');
  } else {
    lines.push(`Delta: +${added.length} added, ~${changed.length} changed, -${removed.length} removed`);
    for (const e of changed.slice(0, 60)) {
      lines.push(`~ ${e.ref ? `[${e.ref}] ` : ''}${e.before} => ${e.after}`);
    }
    for (const e of added.slice(0, 80)) {
      lines.push(`+ ${e.ref ? `[${e.ref}] ` : ''}${e.after}`);
    }
    for (const e of removed.slice(0, 40)) {
      lines.push(`- ${e.ref ? `[${e.ref}] ` : ''}${e.before}`);
    }
    const omitted =
      Math.max(0, changed.length - 60) + Math.max(0, added.length - 80) + Math.max(0, removed.length - 40);
    if (omitted > 0) lines.push(`... (${omitted} more changes omitted)`);
  }

  const formatted = lines.join('\n');
  const baselineChars = Math.max(1, next.formatted.length);
  const diffChars = formatted.length;

  return {
    urlChanged,
    prevUrl: prev.url,
    url: next.url,
    titleChanged,
    prevTitle: prev.title,
    title: next.title,
    added,
    removed,
    changed,
    formatted,
    baselineChars,
    diffChars,
    savingsPercent: savingsPercent(baselineChars, diffChars),
    approxTokens: estimateTokens(formatted),
  };
}
