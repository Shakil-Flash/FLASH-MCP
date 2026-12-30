import type { ElementFingerprint, Rect, RefEntry } from './types.js';

export class RefStore {
  private byRef = new Map<string, RefEntry>();
  private byBackendId = new Map<number, string>();
  private bySemanticKey = new Map<string, string>();
  private nextNum = 1;

  clear(): void {
    this.byRef.clear();
    this.byBackendId.clear();
    this.bySemanticKey.clear();
    this.nextNum = 1;
  }

  size(): number {
    return this.byRef.size;
  }

  normalizeRef(input: string): string {
    const trimmed = input.trim();
    if (trimmed.startsWith('@')) return trimmed.slice(1);
    if (trimmed.startsWith('[') && trimmed.endsWith(']')) return trimmed.slice(1, -1);
    return trimmed;
  }

  get(rawRef: string): RefEntry | undefined {
    return this.byRef.get(this.normalizeRef(rawRef));
  }

  list(): RefEntry[] {
    return Array.from(this.byRef.values());
  }

  getInteractiveWithBounds(): RefEntry[] {
    return Array.from(this.byRef.values()).filter(
      (e) => e.interactive && e.bounds && e.bounds.width > 1 && e.bounds.height > 1,
    );
  }

  /**
   * Assign a stable ref id for a node. Reuses existing ref if backendDOMNodeId
   * or strong semantic key matches a previously indexed node.
   */
  assign(params: {
    backendDOMNodeId: number;
    frameId?: string;
    sessionId?: string;
    fingerprint: ElementFingerprint;
    bounds?: Rect;
    interactive: boolean;
  }): string {
    const { backendDOMNodeId, frameId, sessionId, fingerprint, bounds, interactive } = params;
    const semKey = makeSemanticKey(fingerprint);

    const bKey = `${sessionId ?? 'main'}:${backendDOMNodeId}`;
    let ref = this.byBackendId.get(bKey as unknown as number);
    if (!ref && semKey) {
      const candidate = this.bySemanticKey.get(semKey);
      if (candidate) {
        const existing = this.byRef.get(candidate);
        // Only reuse by semantic key if role+name match cleanly (prevents cross-type confusion)
        if (existing && existing.fingerprint.role === fingerprint.role && existing.fingerprint.name === fingerprint.name) {
          this.byBackendId.delete(`${existing.sessionId ?? 'main'}:${existing.backendDOMNodeId}` as unknown as number);
          ref = candidate;
        }
      }
    }

    if (!ref) {
      ref = `e${this.nextNum++}`;
    }

    const entry: RefEntry = {
      ref,
      backendDOMNodeId,
      frameId,
      sessionId,
      fingerprint,
      bounds,
      interactive,
      lastSeenAt: Date.now(),
    };
    this.byRef.set(ref, entry);
    this.byBackendId.set(bKey as unknown as number, ref);
    if (semKey) this.bySemanticKey.set(semKey, ref);
    return ref;
  }

  updateBackendId(ref: string, newBackendId: number, bounds?: Rect): void {
    const entry = this.byRef.get(this.normalizeRef(ref));
    if (!entry) return;
    this.byBackendId.delete(`${entry.sessionId ?? 'main'}:${entry.backendDOMNodeId}` as unknown as number);
    entry.backendDOMNodeId = newBackendId;
    if (bounds) entry.bounds = bounds;
    entry.lastSeenAt = Date.now();
    this.byBackendId.set(`${entry.sessionId ?? 'main'}:${newBackendId}` as unknown as number, entry.ref);
  }
}

function makeSemanticKey(fp: ElementFingerprint): string {
  if (!fp.name && !fp.id && !fp.testId && !fp.placeholder && !fp.href) {
    return '';
  }
  return [
    fp.frameId ?? 'main',
    fp.role,
    fp.tag,
    fp.id ?? '',
    fp.testId ?? '',
    fp.name.slice(0, 80),
    fp.placeholder ?? '',
    fp.nthOfRole,
  ].join('|');
}
