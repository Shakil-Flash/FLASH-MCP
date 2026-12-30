import { FlashError } from '../utils/errors.js';
import { winInputHelper } from './win-helper.js';

export type OsUiAction = 'tree' | 'find' | 'invoke' | 'set_value';

export interface OsUiNode {
  runtimeId: string;
  controlType: string;
  name: string;
  rect: { x: number; y: number; w: number; h: number };
  enabled: boolean;
}

export interface OsUiInput {
  action: OsUiAction;
  hwnd?: string;
  processName?: string;
  windowTitle?: string;
  ref?: string;
  name?: string;
  controlType?: string;
  value?: string;
  maxDepth?: number;
  maxNodes?: number;
}

// Bounded ref cache: @uN -> { hwnd, runtimeId, expiresAt }
const uiRefs = new Map<string, { hwnd: string; runtimeId: string; expiresAt: number }>();
let lastHwnd = '';

export function formatUiTree(windowTitle: string, hwnd: string, nodes: OsUiNode[]): string {
  uiRefs.clear();
  lastHwnd = hwnd;
  const expiresAt = Date.now() + 30000;
  const lines = [`Window: ${windowTitle || '(untitled)'} [hwnd=${hwnd}] (${nodes.length} elements)`];
  nodes.forEach((n, idx) => {
    const ref = `@u${idx + 1}`;
    if (n.runtimeId) uiRefs.set(ref, { hwnd, runtimeId: n.runtimeId, expiresAt });
    const dis = n.enabled ? '' : ' [disabled]';
    const label = n.name ? ` "${n.name}"` : '';
    lines.push(`[${ref}] ${n.controlType}${label} (${n.rect.x},${n.rect.y} ${n.rect.w}x${n.rect.h})${dis}`);
  });
  return lines.join('\n');
}

export function resolveUiRef(ref?: string): { hwnd: string; runtimeId: string } | undefined {
  if (!ref) return undefined;
  const key = ref.startsWith('@') ? ref : `@${ref}`;
  const entry = uiRefs.get(key);
  if (!entry || Date.now() > entry.expiresAt) return undefined;
  return { hwnd: entry.hwnd, runtimeId: entry.runtimeId };
}

export async function executeOsUi(input: OsUiInput): Promise<{ formatted?: string; data: Record<string, unknown> }> {
  const cached = resolveUiRef(input.ref);
  if (input.ref && !cached) {
    throw new FlashError('ELEMENT_NOT_FOUND', `UI ref "${input.ref}" expired or not found. Run flash_ui(action="tree") first.`);
  }
  const res = await winInputHelper.call<{
    hwnd?: string;
    windowTitle?: string;
    nodes?: OsUiNode[];
    ok?: boolean;
    method?: string;
    name?: string;
  }>(
    'uia',
    {
      action: input.action,
      hwnd: cached?.hwnd ?? input.hwnd ?? (input.action !== 'tree' && !input.processName && !input.windowTitle ? lastHwnd || undefined : undefined),
      processName: input.processName,
      windowTitle: input.windowTitle,
      runtimeId: cached?.runtimeId,
      name: input.name,
      controlType: input.controlType,
      value: input.value,
      maxDepth: input.maxDepth ?? 4,
      maxNodes: input.maxNodes ?? 120,
    },
    18000,
  );

  if (input.action === 'tree' || input.action === 'find') {
    const formatted = formatUiTree(String(res.windowTitle ?? ''), String(res.hwnd ?? ''), res.nodes ?? []);
    return { formatted, data: res };
  }
  return { data: res };
}
