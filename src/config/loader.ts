import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { FlashError } from '../utils/errors.js';
import { PERFORMANCE_PRESETS } from './defaults.js';
import { FlashConfigSchema, type FlashConfig, type FlashConfigPatch, type PerformanceProfile, type ToolPreset } from './schema.js';

export function getDefaultDataDir(): string {
  return path.join(os.homedir(), '.flash-mcp');
}

export function getUserConfigPath(): string {
  return path.join(getDefaultDataDir(), 'config.json');
}

export function findProjectConfigPath(cwd: string = process.cwd()): string | undefined {
  const candidates = ['flash-mcp.config.json', '.flash-mcp.json', path.join('.flash-mcp', 'config.json')];
  for (const rel of candidates) {
    const full = path.resolve(cwd, rel);
    if (fs.existsSync(full) && fs.statSync(full).isFile()) {
      return full;
    }
  }
  return undefined;
}

export function deepMerge<T extends Record<string, unknown>>(base: T, patch: Record<string, unknown>): T {
  const out: Record<string, unknown> = { ...base };
  for (const [key, val] of Object.entries(patch)) {
    if (val === undefined) continue;
    const prev = out[key];
    if (isPlainObject(prev) && isPlainObject(val)) {
      out[key] = deepMerge(prev, val);
    } else {
      out[key] = val;
    }
  }
  return out as T;
}

function isPlainObject(val: unknown): val is Record<string, unknown> {
  return typeof val === 'object' && val !== null && !Array.isArray(val);
}

function readJsonFile(filePath: string): Record<string, unknown> {
  try {
    const raw = fs.readFileSync(filePath, 'utf8');
    const parsed = JSON.parse(raw);
    if (!isPlainObject(parsed)) {
      throw new FlashError('CONFIG_ERROR', `Config file must contain a JSON object: ${filePath}`);
    }
    return parsed;
  } catch (err) {
    if (err instanceof FlashError) throw err;
    throw new FlashError('CONFIG_ERROR', `Failed to read config file ${filePath}: ${(err as Error).message}`, {
      cause: err,
    });
  }
}

export function envToConfigPatch(env: NodeJS.ProcessEnv = process.env): FlashConfigPatch {
  const patch: Record<string, unknown> = {};
  const set = (section: string, key: string, value: unknown) => {
    if (value === undefined) return;
    if (!patch[section]) patch[section] = {};
    (patch[section] as Record<string, unknown>)[key] = value;
  };
  const parseBool = (v?: string): boolean | undefined => {
    if (v === undefined || v === '') return undefined;
    if (['1', 'true', 'yes', 'on'].includes(v.toLowerCase())) return true;
    if (['0', 'false', 'no', 'off'].includes(v.toLowerCase())) return false;
    return undefined;
  };
  const parseList = (v?: string): string[] | undefined => {
    if (!v) return undefined;
    return v
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
  };
  const parseIntVal = (v?: string): number | undefined => {
    if (!v) return undefined;
    const n = Number.parseInt(v, 10);
    return Number.isFinite(n) ? n : undefined;
  };

  set('browser', 'executablePath', env.FLASH_MCP_BROWSER_PATH);
  set('browser', 'cdpUrl', env.FLASH_MCP_CDP_URL);
  set('browser', 'headless', parseBool(env.FLASH_MCP_HEADLESS));
  set('browser', 'profile', env.FLASH_MCP_PROFILE);
  set('browser', 'mode', env.FLASH_MCP_BROWSER_MODE);
  set('browser', 'proxy', env.FLASH_MCP_PROXY);
  set('performance', 'profile', env.FLASH_MCP_PERF_PROFILE);
  set('tools', 'preset', env.FLASH_MCP_TOOL_PRESET);
  set('snapshot', 'defaultMode', env.FLASH_MCP_SNAPSHOT_MODE);
  set('snapshot', 'outputFormat', env.FLASH_MCP_OUTPUT_FORMAT);
  set('security', 'readOnly', parseBool(env.FLASH_MCP_READ_ONLY));
  set('security', 'allowEval', parseBool(env.FLASH_MCP_ALLOW_EVAL));
  set('security', 'allowDomains', parseList(env.FLASH_MCP_ALLOW_DOMAINS));
  set('security', 'denyDomains', parseList(env.FLASH_MCP_DENY_DOMAINS));
  set('security', 'allowPrivateNetworks', parseBool(env.FLASH_MCP_ALLOW_PRIVATE_NETWORKS));
  set('transport', 'type', env.FLASH_MCP_TRANSPORT);
  set('transport', 'httpHost', env.FLASH_MCP_HTTP_HOST);
  set('transport', 'httpPort', parseIntVal(env.FLASH_MCP_HTTP_PORT));
  set('transport', 'httpAuthToken', env.FLASH_MCP_HTTP_TOKEN);
  set('logging', 'level', env.FLASH_MCP_LOG_LEVEL);
  set('logging', 'json', parseBool(env.FLASH_MCP_LOG_JSON));
  set('plugins', 'paths', parseList(env.FLASH_MCP_PLUGINS));
  set('plugins', 'dataDir', env.FLASH_MCP_DATA_DIR);

  return patch as FlashConfigPatch;
}

export interface LoadConfigOptions {
  configPath?: string;
  overrides?: FlashConfigPatch;
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  ignoreFiles?: boolean;
}

export interface LoadedConfig {
  config: FlashConfig;
  sources: string[];
}

/**
 * Layered config resolution:
 * defaults < user (~/.flash-mcp/config.json) < project (flash-mcp.config.json) < explicit configPath < env < overrides
 * Also applies performance preset defaults before explicit field overrides in each layer if specified.
 */
export function loadConfig(options: LoadConfigOptions = {}): LoadedConfig {
  const sources: string[] = ['defaults'];
  let raw: Record<string, unknown> = {};

  if (!options.ignoreFiles) {
    const userPath = getUserConfigPath();
    if (fs.existsSync(userPath)) {
      raw = deepMerge(raw, readJsonFile(userPath));
      sources.push(userPath);
    }
    const projectPath = findProjectConfigPath(options.cwd);
    if (projectPath) {
      raw = deepMerge(raw, readJsonFile(projectPath));
      sources.push(projectPath);
    }
  }

  if (options.configPath) {
    const abs = path.resolve(options.cwd ?? process.cwd(), options.configPath);
    raw = deepMerge(raw, readJsonFile(abs));
    sources.push(abs);
  }

  const envPatch = envToConfigPatch(options.env);
  if (Object.keys(envPatch).length > 0) {
    raw = deepMerge(raw, envPatch as Record<string, unknown>);
    sources.push('env');
  }

  if (options.overrides) {
    raw = deepMerge(raw, options.overrides as Record<string, unknown>);
    sources.push('overrides');
  }

  // If a performance profile is selected, merge preset defaults beneath explicit overrides.
  const perfObj = raw.performance;
  if (isPlainObject(perfObj) && typeof perfObj.profile === 'string') {
    const profile = perfObj.profile as PerformanceProfile;
    if (profile in PERFORMANCE_PRESETS) {
      const presetPatch = PERFORMANCE_PRESETS[profile] as Record<string, unknown>;
      raw = deepMerge(presetPatch, raw);
    }
  }

  const parsed = FlashConfigSchema.safeParse(raw);
  if (!parsed.success) {
    const msg = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
    throw new FlashError('CONFIG_ERROR', `Invalid FLASH MCP configuration: ${msg}`, {
      details: { issues: parsed.error.issues },
    });
  }

  return { config: parsed.data, sources };
}

export function applyConfigPatch(current: FlashConfig, patch: FlashConfigPatch): FlashConfig {
  const merged = deepMerge(
    current as unknown as Record<string, unknown>,
    patch as unknown as Record<string, unknown>,
  );
  const parsed = FlashConfigSchema.safeParse(merged);
  if (!parsed.success) {
    const msg = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
    throw new FlashError('CONFIG_ERROR', `Invalid configuration update: ${msg}`, {
      details: { issues: parsed.error.issues },
    });
  }
  return parsed.data;
}

export function applyPerformancePreset(current: FlashConfig, preset: PerformanceProfile): FlashConfig {
  return applyConfigPatch(current, PERFORMANCE_PRESETS[preset]);
}

export function applyToolPreset(current: FlashConfig, preset: ToolPreset): FlashConfig {
  return applyConfigPatch(current, { tools: { preset } });
}
