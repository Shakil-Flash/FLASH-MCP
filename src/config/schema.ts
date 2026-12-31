import { z } from 'zod';

export const PerformanceProfileSchema = z.enum(['turbo', 'balanced', 'faithful']);
export const ToolPresetSchema = z.enum(['core', 'standard', 'full']);
export const OutputFormatSchema = z.enum(['compact-text', 'json', 'hybrid']);
export const SnapshotModeSchema = z.enum(['compact', 'interactive', 'full', 'a11y', 'markdown', 'json']);
export const InteractionModeSchema = z.enum(['fast', 'human']);
export const CursorModeSchema = z.enum(['instant', 'fast', 'demo']);
export const PostActionSnapshotSchema = z.enum(['none', 'diff', 'compact', 'interactive']);
export const BlockCategorySchema = z.enum(['image', 'font', 'media', 'stylesheet', 'tracker', 'websocket']);

export const BrowserConfigSchema = z.object({
  mode: z.enum(['launch', 'attach', 'auto']).default('launch'),
  autoStartBridge: z.boolean().default(true),
  executablePath: z.string().optional(),
  cdpUrl: z.string().optional(),
  debuggingPort: z.number().int().min(1).max(65535).optional(),
  headless: z.boolean().default(true),
  profile: z.string().optional(),
  userDataDir: z.string().optional(),
  viewport: z
    .object({
      width: z.number().int().min(320).max(7680).default(1280),
      height: z.number().int().min(240).max(4320).default(800),
      deviceScaleFactor: z.number().min(0.5).max(4).default(1),
    })
    .default({}),
  args: z.array(z.string()).default([]),
  ignoreDefaultArgs: z.array(z.string()).default([]),
  locale: z.string().optional(),
  timezone: z.string().optional(),
  userAgent: z.string().optional(),
  proxy: z.string().optional(),
  ignoreHTTPSErrors: z.boolean().default(false),
  autoCloseOnIdleMs: z.number().int().min(0).default(0),
  keepBrowserOpen: z.boolean().default(false),
  maxTabs: z.number().int().min(1).max(100).default(20),
});

export const PerformanceConfigSchema = z.object({
  profile: PerformanceProfileSchema.default('balanced'),
  navigationTimeoutMs: z.number().int().min(1000).max(180000).default(30000),
  actionTimeoutMs: z.number().int().min(500).max(120000).default(10000),
  cdpTimeoutMs: z.number().int().min(500).max(120000).default(15000),
  interactionMode: InteractionModeSchema.default('fast'),
  blockCategories: z.array(BlockCategorySchema).default([]),
  blockUrlPatterns: z.array(z.string()).default([]),
  autoWaitStabilityMs: z.number().int().min(0).max(5000).default(60),
  defaultWaitUntil: z.enum(['commit', 'domcontentloaded', 'load', 'networkidle']).default('domcontentloaded'),
  captureResponseBodies: z.boolean().default(false),
  maxResponseBodyBytes: z.number().int().min(1024).max(10_000_000).default(262_144),
  networkBufferSize: z.number().int().min(50).max(5000).default(500),
  consoleBufferSize: z.number().int().min(50).max(5000).default(500),
  maxConcurrency: z.number().int().min(1).max(32).default(8),
  disableAnimations: z.boolean().default(false),
  visualCursor: z.boolean().default(true),
  cursorMode: CursorModeSchema.default('fast'),
  autoDismissPopups: z.boolean().default(false),
});

export const OriginRuleSchema = z.object({
  pattern: z.string().min(1),
  preset: PerformanceProfileSchema.optional(),
  readOnly: z.boolean().optional(),
  allowEval: z.boolean().optional(),
  blockCategories: z.array(BlockCategorySchema).optional(),
  blockUrlPatterns: z.array(z.string()).optional(),
  headers: z.record(z.string()).optional(),
  defaultSnapshotMode: SnapshotModeSchema.optional(),
  wrapUntrusted: z.boolean().optional(),
  sanitizePromptInjection: z.boolean().optional(),
});

export const SnapshotConfigSchema = z.object({
  defaultMode: SnapshotModeSchema.default('compact'),
  postActionSnapshot: PostActionSnapshotSchema.default('diff'),
  maxNodes: z.number().int().min(20).max(10000).default(600),
  maxChars: z.number().int().min(500).max(500_000).default(24000),
  tokenBudget: z.number().int().min(0).max(100_000).default(0),
  collapseRepeats: z.boolean().default(true),
  viewportOnly: z.boolean().default(false),
  includeIframes: z.boolean().default(true),
  includeOOPIFs: z.boolean().default(true),
  includeShadowDom: z.boolean().default(true),
  includeCursorHints: z.boolean().default(true),
  includeUrls: z.boolean().default(true),
  includeTelemetry: z.boolean().default(true),
  sanitizePromptInjection: z.boolean().default(true),
  wrapUntrusted: z.boolean().default(false),
  outputFormat: OutputFormatSchema.default('compact-text'),
});

export const ToolsConfigSchema = z.object({
  preset: ToolPresetSchema.default('standard'),
  include: z.array(z.string()).default([]),
  exclude: z.array(z.string()).default([]),
});

export const SecurityConfigSchema = z.object({
  readOnly: z.boolean().default(false),
  allowEval: z.boolean().default(true),
  allowDesktopControl: z.boolean().default(false),
  allowDesktopApps: z.array(z.string()).default([]),
  denyDesktopApps: z.array(z.string()).default([]),
  auditLog: z.boolean().default(true),
  allowFileUrls: z.boolean().default(false),
  allowPrivateNetworks: z.boolean().default(true),
  allowDomains: z.array(z.string()).default([]),
  denyDomains: z.array(z.string()).default([]),
  allowUploads: z.boolean().default(true),
  uploadRoots: z.array(z.string()).default([]),
  allowDownloads: z.boolean().default(true),
  downloadDir: z.string().optional(),
  redactHeaders: z.array(z.string()).default([]),
  rateLimitPerMinute: z.number().int().min(0).default(0),
  maxResponseChars: z.number().int().min(1000).max(500_000).default(60000),
});

export const TransportConfigSchema = z.object({
  type: z.enum(['stdio', 'http']).default('stdio'),
  httpHost: z.string().default('127.0.0.1'),
  httpPort: z.number().int().min(0).max(65535).default(3847),
  httpAuthToken: z.string().optional(),
  corsOrigins: z.array(z.string()).default(['http://localhost:*', 'http://127.0.0.1:*']),
});

export const PluginsConfigSchema = z.object({
  enabled: z.boolean().default(true),
  paths: z.array(z.string()).default([]),
  macrosDir: z.string().optional(),
  dataDir: z.string().optional(),
});

export const LoggingConfigSchema = z.object({
  level: z.enum(['debug', 'info', 'warn', 'error', 'silent']).default('info'),
  json: z.boolean().default(false),
  recordHistory: z.boolean().default(true),
  maxHistorySize: z.number().int().min(10).max(1000).default(200),
});

export const FlashConfigSchema = z.object({
  browser: BrowserConfigSchema.default({}),
  performance: PerformanceConfigSchema.default({}),
  snapshot: SnapshotConfigSchema.default({}),
  tools: ToolsConfigSchema.default({}),
  security: SecurityConfigSchema.default({}),
  transport: TransportConfigSchema.default({}),
  plugins: PluginsConfigSchema.default({}),
  logging: LoggingConfigSchema.default({}),
  originRules: z.array(OriginRuleSchema).default([]),
  watchConfig: z.boolean().default(false),
});

export type OriginRule = z.infer<typeof OriginRuleSchema>;

export type FlashConfig = z.infer<typeof FlashConfigSchema>;
export type PerformanceProfile = z.infer<typeof PerformanceProfileSchema>;
export type ToolPreset = z.infer<typeof ToolPresetSchema>;
export type OutputFormat = z.infer<typeof OutputFormatSchema>;
export type SnapshotMode = z.infer<typeof SnapshotModeSchema>;
export type InteractionMode = z.infer<typeof InteractionModeSchema>;
export type CursorMode = z.infer<typeof CursorModeSchema>;
export type PostActionSnapshot = z.infer<typeof PostActionSnapshotSchema>;
export type BlockCategory = z.infer<typeof BlockCategorySchema>;

export type DeepPartial<T> = {
  [K in keyof T]?: T[K] extends Array<infer U>
    ? Array<U>
    : T[K] extends object
      ? DeepPartial<T[K]>
      : T[K];
};

export type FlashConfigPatch = DeepPartial<FlashConfig>;
