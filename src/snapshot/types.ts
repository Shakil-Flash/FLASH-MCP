import type { SnapshotMode } from '../config/schema.js';

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface ElementFingerprint {
  role: string;
  name: string;
  tag: string;
  id?: string;
  testId?: string;
  inputType?: string;
  placeholder?: string;
  href?: string;
  frameId?: string;
  nthOfRole: number;
}

export interface RefEntry {
  ref: string;
  backendDOMNodeId: number;
  frameId?: string;
  sessionId?: string;
  fingerprint: ElementFingerprint;
  bounds?: Rect;
  interactive: boolean;
  lastSeenAt: number;
}

export interface SnapshotNode {
  ref?: string;
  backendDOMNodeId?: number;
  sessionId?: string;
  role: string;
  name: string;
  tag?: string;
  value?: string;
  text?: string;
  href?: string;
  placeholder?: string;
  inputType?: string;
  level?: number;
  depth: number;
  interactive: boolean;
  states: string[];
  bounds?: Rect;
  inViewport: boolean;
  frameId?: string;
  frameName?: string;
  cursorPointer?: boolean;
  childrenCount?: number;
  signature: string;
}

export interface ViewportInfo {
  width: number;
  height: number;
  scrollX: number;
  scrollY: number;
  scrollHeight: number;
  readyState: string;
}

export interface SnapshotResult {
  url: string;
  title: string;
  mode: SnapshotMode;
  timestamp: number;
  captureMs: number;
  viewport: ViewportInfo;
  nodes: SnapshotNode[];
  markdown?: string;
  rawNodeCount: number;
  truncated: boolean;
  collapsedCount?: number;
  budgetDropped?: number;
  oopifCount?: number;
  sanitization?: {
    wrapped: boolean;
    suspiciousPhrases: string[];
    hiddenNodesRemoved: number;
    boundaryId?: string;
  };
  frameCount: number;
  formatted: string;
  approxTokens: number;
}

export interface SnapshotDiffEntry {
  kind: 'added' | 'removed' | 'changed';
  ref?: string;
  role: string;
  name: string;
  before?: string;
  after?: string;
  node?: SnapshotNode;
}

export interface SnapshotDiffResult {
  urlChanged: boolean;
  prevUrl: string;
  url: string;
  titleChanged: boolean;
  prevTitle: string;
  title: string;
  added: SnapshotDiffEntry[];
  removed: SnapshotDiffEntry[];
  changed: SnapshotDiffEntry[];
  formatted: string;
  baselineChars: number;
  diffChars: number;
  savingsPercent: number;
  approxTokens: number;
}
