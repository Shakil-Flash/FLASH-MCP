const DEFAULT_REDACTED_HEADERS = new Set([
  'authorization',
  'proxy-authorization',
  'cookie',
  'set-cookie',
  'x-api-key',
  'x-auth-token',
  'x-access-token',
  'x-csrf-token',
  'x-xsrf-token',
  'api-key',
]);

export function redactHeaders(
  headers: Record<string, unknown> | undefined,
  extraNames: string[] = [],
): Record<string, string> {
  if (!headers) return {};
  const extra = new Set(extraNames.map((n) => n.toLowerCase()));
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(headers)) {
    const lk = k.toLowerCase();
    if (DEFAULT_REDACTED_HEADERS.has(lk) || extra.has(lk)) {
      out[k] = '[REDACTED]';
    } else {
      out[k] = Array.isArray(v) ? v.join(', ') : String(v ?? '');
    }
  }
  return out;
}

const TOKEN_PATTERNS: RegExp[] = [
  /Bearer\s+[A-Za-z0-9._\-~+/]+=*/gi,
  /Basic\s+[A-Za-z0-9+/]+=*/gi,
  /(api[_-]?key|access[_-]?token|secret|password)=([^&\s]+)/gi,
];

export function redactText(text: string): string {
  let out = text;
  out = out.replace(TOKEN_PATTERNS[0], 'Bearer [REDACTED]');
  out = out.replace(TOKEN_PATTERNS[1], 'Basic [REDACTED]');
  out = out.replace(TOKEN_PATTERNS[2], '$1=[REDACTED]');
  return out;
}

export function truncate(text: string, maxChars: number): { text: string; truncated: boolean } {
  if (maxChars <= 0 || text.length <= maxChars) return { text, truncated: false };
  return {
    text: `${text.slice(0, maxChars)}\n... [truncated ${text.length - maxChars} chars]`,
    truncated: true,
  };
}
