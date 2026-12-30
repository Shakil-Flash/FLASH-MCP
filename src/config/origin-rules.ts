import type { OriginRule } from '../config/schema.js';
import { matchesUrlPattern } from '../utils/glob.js';

export interface EffectiveOriginPolicy {
  matchedRules: string[];
  rule?: OriginRule;
  readOnly?: boolean;
  allowEval?: boolean;
  preset?: OriginRule['preset'];
  blockCategories?: OriginRule['blockCategories'];
  blockUrlPatterns?: string[];
  headers?: Record<string, string>;
  defaultSnapshotMode?: OriginRule['defaultSnapshotMode'];
  wrapUntrusted?: boolean;
  sanitizePromptInjection?: boolean;
}

/**
 * Resolves layered per-origin rules matching a URL. Later matching rules
 * override earlier ones; header maps merge cleanly.
 */
export function resolveOriginPolicy(url: string, rules: OriginRule[]): EffectiveOriginPolicy {
  const matched: OriginRule[] = [];
  for (const r of rules) {
    if (matchesUrlPattern(url, r.pattern)) {
      matched.push(r);
    }
  }
  if (matched.length === 0) {
    return { matchedRules: [] };
  }

  const out: EffectiveOriginPolicy = {
    matchedRules: matched.map((m) => m.pattern),
  };
  let mergedHeaders: Record<string, string> | undefined;
  let mergedBlockUrls: string[] | undefined;

  for (const r of matched) {
    if (r.readOnly !== undefined) out.readOnly = r.readOnly;
    if (r.allowEval !== undefined) out.allowEval = r.allowEval;
    if (r.preset !== undefined) out.preset = r.preset;
    if (r.blockCategories !== undefined) out.blockCategories = r.blockCategories;
    if (r.defaultSnapshotMode !== undefined) out.defaultSnapshotMode = r.defaultSnapshotMode;
    if (r.wrapUntrusted !== undefined) out.wrapUntrusted = r.wrapUntrusted;
    if (r.sanitizePromptInjection !== undefined) out.sanitizePromptInjection = r.sanitizePromptInjection;
    if (r.blockUrlPatterns && r.blockUrlPatterns.length > 0) {
      mergedBlockUrls = [...(mergedBlockUrls ?? []), ...r.blockUrlPatterns];
    }
    if (r.headers && Object.keys(r.headers).length > 0) {
      mergedHeaders = { ...(mergedHeaders ?? {}), ...r.headers };
    }
  }
  if (mergedHeaders) out.headers = mergedHeaders;
  if (mergedBlockUrls) out.blockUrlPatterns = Array.from(new Set(mergedBlockUrls));
  out.rule = matched[matched.length - 1];
  return out;
}
