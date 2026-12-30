const regexCache = new Map<string, RegExp>();

/**
 * Compile a glob pattern supporting `*`, `**`, `?` into a RegExp (cached).
 * Matches case-insensitively when `caseInsensitive` is true (default).
 */
export function globToRegExp(pattern: string, caseInsensitive = true): RegExp {
  const key = `${caseInsensitive ? 'i' : 's'}:${pattern}`;
  const cached = regexCache.get(key);
  if (cached) return cached;

  let re = '^';
  let i = 0;
  while (i < pattern.length) {
    const ch = pattern[i];
    if (ch === '*') {
      if (pattern[i + 1] === '*') {
        re += '[\\s\\S]*';
        i += 2;
      } else {
        re += '[^/]*';
        i += 1;
      }
    } else if (ch === '?') {
      re += '.';
      i += 1;
    } else if ('\\^$+?.()|[]{}'.includes(ch)) {
      re += `\\${ch}`;
      i += 1;
    } else {
      re += ch;
      i += 1;
    }
  }
  re += '$';

  const compiled = new RegExp(re, caseInsensitive ? 'i' : '');
  if (regexCache.size > 512) regexCache.clear();
  regexCache.set(key, compiled);
  return compiled;
}

export function matchesGlob(value: string, pattern: string, caseInsensitive = true): boolean {
  // Exact shortcut for common literal matches
  if (!pattern.includes('*') && !pattern.includes('?')) {
    return caseInsensitive ? value.toLowerCase() === pattern.toLowerCase() : value === pattern;
  }
  return globToRegExp(pattern, caseInsensitive).test(value);
}

/**
 * Hostname matcher supporting `*.example.com`, `example.com`, and `*`.
 * Note: `*.example.com` matches both subdomains AND apex `example.com` when
 * convenient via leading dot handling.
 */
export function matchesDomain(hostname: string, pattern: string): boolean {
  const host = hostname.toLowerCase().replace(/\.$/, '');
  const pat = pattern.toLowerCase().trim().replace(/\.$/, '');
  if (!pat) return false;
  if (pat === '*') return true;
  if (pat.startsWith('*.')) {
    const base = pat.slice(2);
    return host === base || host.endsWith(`.${base}`);
  }
  if (pat.includes('*') || pat.includes('?')) {
    return matchesGlob(host, pat, true);
  }
  return host === pat;
}

/**
 * URL matcher accepting full URL globs (using `**` for cross-slash) or simple `*` substring globs.
 */
export function matchesUrlPattern(url: string, pattern: string): boolean {
  const pat = pattern.trim();
  if (!pat) return false;
  if (pat === '*' || pat === '**') return true;
  // Convert single `*` in URL patterns (like `*analytics*` or `https://api.example.com/*`)
  // to match slashes as well, which matches user expectations for URL rules.
  const escaped = pat
    .split(/(\*\*|\*|\?)/g)
    .map((part) => {
      if (part === '**' || part === '*') return '[\\s\\S]*';
      if (part === '?') return '.';
      return part.replace(/[\\^$+?.()|[\]{}]/g, '\\$&');
    })
    .join('');
  return new RegExp(`^${escaped}$`, 'i').test(url);
}
