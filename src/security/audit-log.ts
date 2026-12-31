import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { FlashError } from '../utils/errors.js';
import { matchesUrlPattern } from '../utils/glob.js';
import { redactText } from '../utils/redact.js';

export interface AuditLogEntry {
  ts: string;
  tool: string;
  ok: boolean;
  durationMs: number;
  target?: string;
  error?: string;
}

export function defaultAuditLogPath(): string {
  return path.join(os.homedir(), '.flash-mcp', 'audit.jsonl');
}

export function appendAuditLog(entry: AuditLogEntry, filePath: string = defaultAuditLogPath()): void {
  try {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    const safe: AuditLogEntry = {
      ts: entry.ts,
      tool: entry.tool,
      ok: entry.ok,
      durationMs: entry.durationMs,
      ...(entry.target ? { target: redactText(entry.target).slice(0, 200) } : {}),
      ...(entry.error ? { error: redactText(entry.error).slice(0, 240) } : {}),
    };
    fs.appendFileSync(filePath, `${JSON.stringify(safe)}\n`, 'utf8');
  } catch {
    // Audit logging must never crash tool execution
  }
}

export function readRecentAuditEntries(limit = 50, filePath: string = defaultAuditLogPath()): AuditLogEntry[] {
  if (!fs.existsSync(filePath)) return [];
  try {
    const lines = fs.readFileSync(filePath, 'utf8').trim().split(/\r?\n/).filter(Boolean);
    const out: AuditLogEntry[] = [];
    for (const ln of lines.slice(-Math.max(1, Math.min(500, limit)))) {
      try {
        out.push(JSON.parse(ln) as AuditLogEntry);
      } catch {
        // skip malformed line
      }
    }
    return out;
  } catch {
    return [];
  }
}

/**
 * Checks whether a target desktop app/process/window title is allowed by
 * `security.allowDesktopApps` and `security.denyDesktopApps`.
 */
export function checkDesktopAppPolicy(
  target: string | undefined,
  policy: { allowDesktopApps: string[]; denyDesktopApps: string[] },
): void {
  if (!target) return;
  const hay = target.toLowerCase();
  for (const deny of policy.denyDesktopApps) {
    const pat = deny.toLowerCase();
    if (pat && (hay.includes(pat) || matchesUrlPattern(hay, pat))) {
      throw new FlashError(
        'SECURITY_BLOCKED',
        `Desktop target "${target}" is blocked by security.denyDesktopApps rule "${deny}".`,
      );
    }
  }
  if (policy.allowDesktopApps.length > 0) {
    const ok = policy.allowDesktopApps.some((allow) => {
      const pat = allow.toLowerCase();
      return pat && (hay.includes(pat) || matchesUrlPattern(hay, pat));
    });
    if (!ok) {
      throw new FlashError(
        'SECURITY_BLOCKED',
        `Desktop target "${target}" is not permitted by security.allowDesktopApps.`,
      );
    }
  }
}
