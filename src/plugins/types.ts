import type { z } from 'zod';
import type { FlashConfig } from '../config/schema.js';
import type { FlashTab } from '../engine/tab.js';
import type { SavedMacro } from '../macro/schema.js';
import type { Logger } from '../utils/logger.js';

export interface SiteAdapter {
  name: string;
  urlPattern: string;
  hints?: string;
  waitSelector?: string;
  defaultSnapshotMode?: 'compact' | 'interactive' | 'full' | 'a11y' | 'markdown' | 'json';
  extract?: {
    itemSelector?: string;
    fields: Record<string, string>;
  };
}

export interface PluginToolDefinition {
  name: string;
  description: string;
  inputSchema: z.ZodRawShape;
  handler: (args: Record<string, unknown>, ctx: PluginRuntimeContext) => Promise<unknown>;
}

export interface PluginRuntimeContext {
  getConfig(): FlashConfig;
  ensureTab(): Promise<FlashTab>;
  logger: Logger;
}

export interface FlashHooks {
  beforeTool?: (ctx: { tool: string; args: Record<string, unknown> }) => Promise<void> | void;
  afterTool?: (ctx: { tool: string; args: Record<string, unknown>; durationMs: number; ok: boolean }) => Promise<void> | void;
  beforeNavigate?: (ctx: { tab: FlashTab; url: string }) => Promise<string | void> | string | void;
  afterNavigate?: (ctx: { tab: FlashTab; url: string }) => Promise<void> | void;
  onSnapshot?: (ctx: { tab: FlashTab; url: string; formatted: string }) => Promise<string | void> | string | void;
  onError?: (ctx: { tool: string; error: Error }) => Promise<void> | void;
}

export interface FlashPluginAPI {
  registerTool(tool: PluginToolDefinition): void;
  registerHook<K extends keyof FlashHooks>(event: K, handler: NonNullable<FlashHooks[K]>): void;
  registerSiteAdapter(adapter: SiteAdapter): void;
  registerMacro(macro: SavedMacro): void;
  getConfig(): FlashConfig;
  logger: Logger;
}

export interface FlashPlugin {
  name: string;
  version?: string;
  description?: string;
  setup(api: FlashPluginAPI): Promise<void> | void;
}
