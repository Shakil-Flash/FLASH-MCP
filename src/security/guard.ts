import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import type { FlashConfig } from '../config/schema.js';
import { FlashError } from '../utils/errors.js';
import { matchesDomain } from '../utils/glob.js';

const MUTATING_ACTIONS = new Set([
  'click',
  'dblclick',
  'right_click',
  'fill',
  'type',
  'press',
  'select',
  'check',
  'uncheck',
  'clear',
  'drag',
  'upload',
  'eval',
  'dialog',
]);

export function isPrivateOrReservedHost(hostname: string): boolean {
  const h = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (!h) return true;
  if (h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local')) return true;

  const ipType = net.isIP(h);
  if (ipType === 4) {
    const parts = h.split('.').map(Number);
    if (parts.length !== 4 || parts.some((n) => Number.isNaN(n))) return false;
    const [a, b] = parts;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true; // link-local / cloud metadata
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
    return false;
  }

  if (ipType === 6) {
    if (h === '::1' || h === '::' || h.startsWith('::ffff:127.') || h.startsWith('::ffff:10.') || h.startsWith('::ffff:192.168.') || h.startsWith('::ffff:169.254.')) {
      return true;
    }
    if (h.startsWith('fc') || h.startsWith('fd') || h.startsWith('fe80:')) return true;
    return false;
  }

  return false;
}

export class SecurityGuard {
  constructor(private getConfig: () => FlashConfig['security']) {}

  checkNavigationUrl(rawUrl: string): string {
    const sec = this.getConfig();
    const trimmed = rawUrl.trim();
    if (!trimmed) {
      throw new FlashError('INVALID_INPUT', 'URL cannot be empty');
    }

    // Permit benign internal navigation targets
    if (trimmed === 'about:blank') return trimmed;

    let parsed: URL;
    try {
      // Allow omitting scheme for bare hostnames like example.com
      const withScheme = /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed) ? trimmed : `https://${trimmed}`;
      parsed = new URL(withScheme);
    } catch {
      throw new FlashError('INVALID_INPUT', `Invalid URL: ${rawUrl}`);
    }

    const protocol = parsed.protocol.toLowerCase();
    if (protocol === 'javascript:' || protocol === 'vbscript:') {
      throw new FlashError('SECURITY_BLOCKED', `Blocked unsafe URL protocol: ${protocol}`);
    }

    if (protocol === 'file:') {
      if (!sec.allowFileUrls) {
        throw new FlashError('SECURITY_BLOCKED', 'file:// URLs are disabled by security.allowFileUrls=false', {
          hint: 'Enable security.allowFileUrls only for trusted local HTML inspection.',
        });
      }
      return parsed.href;
    }

    if (protocol === 'data:' || protocol === 'chrome:' || protocol === 'chrome-extension:' || protocol === 'devtools:') {
      if (protocol === 'data:') return parsed.href;
      throw new FlashError('SECURITY_BLOCKED', `Blocked internal browser scheme: ${protocol}`);
    }

    if (protocol !== 'http:' && protocol !== 'https:') {
      throw new FlashError('SECURITY_BLOCKED', `Unsupported URL protocol: ${protocol}`);
    }

    const host = parsed.hostname;
    if (!sec.allowPrivateNetworks && isPrivateOrReservedHost(host)) {
      throw new FlashError('SECURITY_BLOCKED', `Navigation to private/local host "${host}" is blocked`, {
        hint: 'Set security.allowPrivateNetworks=true to permit localhost or LAN targets.',
      });
    }

    if (sec.denyDomains.some((pat) => matchesDomain(host, pat))) {
      throw new FlashError('SECURITY_BLOCKED', `Domain "${host}" is blocked by security.denyDomains`);
    }

    if (sec.allowDomains.length > 0 && !sec.allowDomains.some((pat) => matchesDomain(host, pat))) {
      throw new FlashError('SECURITY_BLOCKED', `Domain "${host}" is not in security.allowDomains`, {
        details: { allowDomains: sec.allowDomains },
      });
    }

    return parsed.href;
  }

  checkReadOnly(operation: string, isMutation = true): void {
    if (!isMutation) return;
    if (this.getConfig().readOnly) {
      throw new FlashError('READ_ONLY_MODE', `Operation "${operation}" is blocked because security.readOnly=true`);
    }
  }

  checkAction(action: string): void {
    if (MUTATING_ACTIONS.has(action)) {
      this.checkReadOnly(`act:${action}`, true);
    }
    if (action === 'eval') {
      this.checkEval();
    }
    if (action === 'upload') {
      this.checkUploadAllowed();
    }
  }

  checkEval(): void {
    const sec = this.getConfig();
    if (sec.readOnly) {
      throw new FlashError('READ_ONLY_MODE', 'JavaScript evaluation is blocked because security.readOnly=true');
    }
    if (!sec.allowEval) {
      throw new FlashError('SECURITY_BLOCKED', 'JavaScript evaluation is disabled by security.allowEval=false');
    }
  }

  checkUploadAllowed(): void {
    const sec = this.getConfig();
    if (sec.readOnly) {
      throw new FlashError('READ_ONLY_MODE', 'File uploads are blocked because security.readOnly=true');
    }
    if (!sec.allowUploads) {
      throw new FlashError('SECURITY_BLOCKED', 'File uploads are disabled by security.allowUploads=false');
    }
  }

  validateUploadPaths(filePaths: string[]): string[] {
    this.checkUploadAllowed();
    const sec = this.getConfig();
    const roots = sec.uploadRoots.map((r) => path.resolve(r));
    const resolved: string[] = [];

    for (const raw of filePaths) {
      const abs = path.resolve(raw);
      if (roots.length > 0) {
        const inside = roots.some((root) => {
          const rel = path.relative(root, abs);
          return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
        });
        if (!inside) {
          throw new FlashError('SECURITY_BLOCKED', `Upload path "${raw}" is outside allowed security.uploadRoots`, {
            details: { uploadRoots: roots },
          });
        }
      }
      if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) {
        throw new FlashError('INVALID_INPUT', `Upload file does not exist or is not a file: ${abs}`);
      }
      // Re-check symlink realpath when roots are restricted
      if (roots.length > 0) {
        const real = fs.realpathSync(abs);
        const insideReal = roots.some((root) => {
          const realRoot = fs.existsSync(root) ? fs.realpathSync(root) : root;
          const rel = path.relative(realRoot, real);
          return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
        });
        if (!insideReal) {
          throw new FlashError('SECURITY_BLOCKED', `Upload symlink "${raw}" resolves outside security.uploadRoots`);
        }
      }
      resolved.push(abs);
    }

    return resolved;
  }
}
