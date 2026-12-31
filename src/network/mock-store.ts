import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { NetworkRule } from '../engine/tab.js';
import { FlashError } from '../utils/errors.js';

export interface MockProfile {
  name: string;
  description?: string;
  savedAt: number;
  rules: Array<Omit<NetworkRule, 'id'>>;
}

export function defaultMocksDir(): string {
  return path.join(os.homedir(), '.flash-mcp', 'mocks');
}

function safeName(name: string): string {
  const clean = name.trim().replace(/[^a-zA-Z0-9._-]/g, '_');
  if (!clean) throw new FlashError('INVALID_INPUT', 'Mock profile name cannot be empty');
  return clean;
}

export function saveMockProfile(
  name: string,
  rules: Array<Omit<NetworkRule, 'id'>>,
  options: { description?: string; dir?: string } = {},
): MockProfile {
  const dir = options.dir ?? defaultMocksDir();
  const safe = safeName(name);
  const profile: MockProfile = {
    name: safe,
    description: options.description,
    savedAt: Date.now(),
    rules,
  };
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `${safe}.json`), `${JSON.stringify(profile, null, 2)}\n`, 'utf8');
  return profile;
}

export function loadMockProfile(name: string, dir: string = defaultMocksDir()): MockProfile {
  const filePath = path.join(dir, `${safeName(name)}.json`);
  if (!fs.existsSync(filePath)) {
    throw new FlashError('INVALID_INPUT', `Mock profile "${name}" not found`);
  }
  return JSON.parse(fs.readFileSync(filePath, 'utf8')) as MockProfile;
}

export function listMockProfiles(dir: string = defaultMocksDir()): Array<{ name: string; ruleCount: number; savedAt: number; description?: string }> {
  if (!fs.existsSync(dir)) return [];
  const out: Array<{ name: string; ruleCount: number; savedAt: number; description?: string }> = [];
  for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.json')).sort()) {
    try {
      const p = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')) as MockProfile;
      out.push({ name: p.name, ruleCount: p.rules.length, savedAt: p.savedAt, description: p.description });
    } catch {
      // skip corrupt file
    }
  }
  return out;
}

export function deleteMockProfile(name: string, dir: string = defaultMocksDir()): boolean {
  const filePath = path.join(dir, `${safeName(name)}.json`);
  if (!fs.existsSync(filePath)) return false;
  fs.rmSync(filePath, { force: true });
  return true;
}
