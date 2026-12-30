import { truncate } from '../utils/redact.js';
import type { SnapshotNode, SnapshotResult } from './types.js';

export function formatSnapshot(
  snap: SnapshotResult,
  options: { maxChars: number; includeUrls: boolean },
): string {
  if (snap.mode === 'markdown') {
    const header = `# ${snap.title || 'Untitled'}\nURL: ${snap.url}\n\n`;
    return truncate(header + (snap.markdown ?? ''), options.maxChars).text;
  }

  if (snap.mode === 'json') {
    const slim = {
      url: snap.url,
      title: snap.title,
      viewport: snap.viewport,
      frameCount: snap.frameCount,
      truncated: snap.truncated,
      nodes: snap.nodes.map((n) => ({
        ...(n.ref ? { ref: n.ref } : {}),
        role: n.role,
        name: n.name,
        ...(n.value !== undefined ? { value: n.value } : {}),
        ...(n.href && options.includeUrls ? { href: n.href } : {}),
        ...(n.placeholder ? { placeholder: n.placeholder } : {}),
        ...(n.states.length ? { states: n.states } : {}),
        ...(n.level ? { level: n.level } : {}),
        ...(n.frameName ? { frame: n.frameName } : {}),
      })),
    };
    return truncate(JSON.stringify(slim), options.maxChars).text;
  }

  const lines: string[] = [];
  lines.push(
    `Page: ${snap.title || '(untitled)'} | ${snap.url} | ${snap.viewport.width}x${snap.viewport.height} scroll ${snap.viewport.scrollY}/${snap.viewport.scrollHeight} | ${snap.nodes.length} nodes${snap.frameCount > 1 ? ` (${snap.frameCount} frames)` : ''}${snap.truncated ? ' [truncated]' : ''}`,
  );

  let currentFrame: string | undefined;
  for (const n of snap.nodes) {
    if (n.frameName && n.frameId !== currentFrame) {
      currentFrame = n.frameId;
      lines.push(`--- frame: ${n.frameName} ---`);
    }
    lines.push(formatNodeLine(n, snap.mode, options.includeUrls));
  }

  return truncate(lines.join('\n'), options.maxChars).text;
}

function formatNodeLine(n: SnapshotNode, mode: SnapshotResult['mode'], includeUrls: boolean): string {
  const indent = mode === 'interactive' ? '' : '  '.repeat(Math.min(n.depth, 6));
  const refPrefix = n.ref ? `[${n.ref}] ` : '';

  // Compact text-only line
  if (!n.ref && (n.role === 'statictext' || n.role === 'paragraph' || n.role === 'cell')) {
    return `${indent}${n.name}`;
  }

  const parts: string[] = [];
  const roleLabel = n.role === 'heading' && n.level ? `h${n.level}` : n.role;
  parts.push(`${indent}${refPrefix}${roleLabel}`);

  if (n.inputType && n.role === 'textbox') {
    parts.push(`(${n.inputType})`);
  }

  if (n.name) {
    parts.push(`"${n.name}"`);
  }

  if (n.placeholder && n.placeholder !== n.name) {
    parts.push(`placeholder="${n.placeholder}"`);
  }

  if (n.value !== undefined && n.value !== '' && n.value !== n.name) {
    parts.push(`val="${n.value}"`);
  }

  if (n.states.length > 0) {
    parts.push(`[${n.states.join(',')}]`);
  }

  if (includeUrls && n.href && n.role === 'link') {
    const shortHref = n.href.length > 100 ? `${n.href.slice(0, 97)}...` : n.href;
    parts.push(`-> ${shortHref}`);
  }

  if (mode === 'a11y' && n.bounds && !n.inViewport) {
    parts.push('(offscreen)');
  }

  return parts.join(' ');
}
