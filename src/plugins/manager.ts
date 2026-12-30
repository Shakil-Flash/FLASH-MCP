import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import type { FlashConfig } from '../config/schema.js';
import type { MacroStore } from '../macro/store.js';
import { FlashError } from '../utils/errors.js';
import { matchesUrlPattern } from '../utils/glob.js';
import type { Logger } from '../utils/logger.js';
import type { FlashHooks, FlashPlugin, FlashPluginAPI, PluginToolDefinition, SiteAdapter } from './types.js';

export interface LoadedPluginMeta {
  name: string;
  version?: string;
  description?: string;
  source: string;
  tools: string[];
  adapters: string[];
}

export class PluginManager {
  private plugins: LoadedPluginMeta[] = [];
  private tools: PluginToolDefinition[] = [];
  private adapters: SiteAdapter[] = [];
  private hooks: { [K in keyof FlashHooks]-?: Array<NonNullable<FlashHooks[K]>> } = {
    beforeTool: [],
    afterTool: [],
    beforeNavigate: [],
    afterNavigate: [],
    onSnapshot: [],
    onError: [],
  };

  constructor(
    private getConfig: () => FlashConfig,
    private macroStore: MacroStore,
    private logger: Logger,
  ) {}

  clear(): void {
    this.plugins = [];
    this.tools = [];
    this.adapters = [];
    this.hooks = {
      beforeTool: [],
      afterTool: [],
      beforeNavigate: [],
      afterNavigate: [],
      onSnapshot: [],
      onError: [],
    };
  }

  async loadFromPaths(paths: string[]): Promise<LoadedPluginMeta[]> {
    const loaded: LoadedPluginMeta[] = [];
    for (const rawPath of paths) {
      const abs = path.resolve(rawPath);
      if (!fs.existsSync(abs)) {
        this.logger.warn(`Plugin path not found: ${abs}`);
        continue;
      }
      const stat = fs.statSync(abs);
      if (stat.isDirectory()) {
        const files = fs
          .readdirSync(abs)
          .filter((f) => /\.(mjs|js|cjs)$/i.test(f))
          .sort();
        for (const f of files) {
          loaded.push(await this.loadFile(path.join(abs, f)));
        }
      } else {
        loaded.push(await this.loadFile(abs));
      }
    }
    return loaded;
  }

  async registerPlugin(plugin: FlashPlugin, source = 'inline'): Promise<LoadedPluginMeta> {
    if (!plugin || !plugin.name || typeof plugin.setup !== 'function') {
      throw new FlashError('PLUGIN_ERROR', `Invalid plugin from ${source}: expected { name, setup(api) }`);
    }
    const addedTools: string[] = [];
    const addedAdapters: string[] = [];
    const api: FlashPluginAPI = {
      registerTool: (tool) => {
        this.tools.push(tool);
        addedTools.push(tool.name);
      },
      registerHook: (event, handler) => {
        (this.hooks[event] as Array<typeof handler>).push(handler);
      },
      registerSiteAdapter: (adapter) => {
        this.adapters.push(adapter);
        addedAdapters.push(adapter.name);
      },
      registerMacro: (macro) => {
        this.macroStore.save(macro, false);
      },
      getConfig: () => this.getConfig(),
      logger: this.logger.child(`plugin:${plugin.name}`),
    };

    await plugin.setup(api);
    const meta: LoadedPluginMeta = {
      name: plugin.name,
      version: plugin.version,
      description: plugin.description,
      source,
      tools: addedTools,
      adapters: addedAdapters,
    };
    this.plugins.push(meta);
    this.logger.info(`Loaded plugin "${plugin.name}"`, { tools: addedTools, adapters: addedAdapters });
    return meta;
  }

  private async loadFile(absPath: string): Promise<LoadedPluginMeta> {
    // Bust ESM module cache with query string when reloading
    const url = `${pathToFileURL(absPath).href}?v=${Date.now()}`;
    let mod: { default?: FlashPlugin; plugin?: FlashPlugin };
    try {
      mod = (await import(url)) as { default?: FlashPlugin; plugin?: FlashPlugin };
    } catch (err) {
      throw new FlashError('PLUGIN_ERROR', `Failed to load plugin ${absPath}: ${(err as Error).message}`, {
        cause: err,
      });
    }
    const plugin = mod.default ?? mod.plugin;
    if (!plugin) {
      throw new FlashError('PLUGIN_ERROR', `Plugin file ${absPath} must export default or named \`plugin\``);
    }
    return this.registerPlugin(plugin, absPath);
  }

  listPlugins(): LoadedPluginMeta[] {
    return [...this.plugins];
  }

  getTools(): PluginToolDefinition[] {
    return [...this.tools];
  }

  getToolNames(): string[] {
    return this.tools.map((t) => t.name);
  }

  matchAdapters(url: string): SiteAdapter[] {
    return this.adapters.filter((a) => matchesUrlPattern(url, a.urlPattern));
  }

  async runBeforeTool(tool: string, args: Record<string, unknown>): Promise<void> {
    for (const h of this.hooks.beforeTool) await h({ tool, args });
  }

  async runAfterTool(tool: string, args: Record<string, unknown>, durationMs: number, ok: boolean): Promise<void> {
    for (const h of this.hooks.afterTool) await h({ tool, args, durationMs, ok });
  }

  async runBeforeNavigate(tab: Parameters<NonNullable<FlashHooks['beforeNavigate']>>[0]['tab'], url: string): Promise<string> {
    let current = url;
    for (const h of this.hooks.beforeNavigate) {
      const next = await h({ tab, url: current });
      if (typeof next === 'string' && next.trim()) current = next;
    }
    return current;
  }

  async runAfterNavigate(tab: Parameters<NonNullable<FlashHooks['afterNavigate']>>[0]['tab'], url: string): Promise<void> {
    for (const h of this.hooks.afterNavigate) await h({ tab, url });
  }

  async runOnSnapshot(
    tab: Parameters<NonNullable<FlashHooks['onSnapshot']>>[0]['tab'],
    url: string,
    formatted: string,
  ): Promise<string> {
    let current = formatted;
    for (const h of this.hooks.onSnapshot) {
      const next = await h({ tab, url, formatted: current });
      if (typeof next === 'string') current = next;
    }
    return current;
  }

  async runOnError(tool: string, error: Error): Promise<void> {
    for (const h of this.hooks.onError) {
      try {
        await h({ tool, error });
      } catch {
        // never swallow original error
      }
    }
  }
}
