import { FlashConfigSchema, type BlockCategory, type FlashConfig, type FlashConfigPatch, type PerformanceProfile, type ToolPreset } from './schema.js';

export const DEFAULT_CONFIG: FlashConfig = FlashConfigSchema.parse({});

export const TRACKER_URL_PATTERNS: string[] = [
  '*google-analytics.com*',
  '*googletagmanager.com*',
  '*doubleclick.net*',
  '*facebook.net/en_US/fbevents*',
  '*connect.facebook.net*',
  '*hotjar.com*',
  '*segment.io*',
  '*segment.com/analytics*',
  '*mixpanel.com*',
  '*amplitude.com*',
  '*clarity.ms*',
  '*fullstory.com*',
  '*sentry.io*',
  '*newrelic.com*',
  '*ads-twitter.com*',
  '*criteo.com*',
  '*taboola.com*',
  '*outbrain.com*',
];

export const PERFORMANCE_PRESETS: Record<PerformanceProfile, FlashConfigPatch> = {
  turbo: {
    performance: {
      profile: 'turbo',
      interactionMode: 'fast',
      blockCategories: ['image', 'font', 'media', 'tracker'] as BlockCategory[],
      autoWaitStabilityMs: 20,
      defaultWaitUntil: 'domcontentloaded',
      navigationTimeoutMs: 15000,
      actionTimeoutMs: 6000,
      disableAnimations: true,
    },
    snapshot: {
      defaultMode: 'interactive',
      postActionSnapshot: 'diff',
      maxNodes: 350,
      maxChars: 14000,
    },
  },
  balanced: {
    performance: {
      profile: 'balanced',
      interactionMode: 'fast',
      blockCategories: [],
      autoWaitStabilityMs: 60,
      defaultWaitUntil: 'domcontentloaded',
      navigationTimeoutMs: 30000,
      actionTimeoutMs: 10000,
      disableAnimations: false,
    },
    snapshot: {
      defaultMode: 'compact',
      postActionSnapshot: 'diff',
      maxNodes: 600,
      maxChars: 24000,
    },
  },
  faithful: {
    performance: {
      profile: 'faithful',
      interactionMode: 'human',
      blockCategories: [],
      autoWaitStabilityMs: 180,
      defaultWaitUntil: 'load',
      navigationTimeoutMs: 45000,
      actionTimeoutMs: 15000,
      disableAnimations: false,
    },
    snapshot: {
      defaultMode: 'full',
      postActionSnapshot: 'compact',
      maxNodes: 1500,
      maxChars: 50000,
    },
  },
};

export const TOOL_PRESET_MEMBERS: Record<ToolPreset, string[]> = {
  core: [
    'flash_auto',
    'flash_navigate',
    'flash_snapshot',
    'flash_find',
    'flash_act',
    'flash_macro',
    'flash_extract',
    'flash_screenshot',
    'flash_tabs',
    'flash_debug',
    'flash_fbm',
  ],
  standard: [
    'flash_auto',
    'flash_navigate',
    'flash_snapshot',
    'flash_find',
    'flash_act',
    'flash_macro',
    'flash_extract',
    'flash_screenshot',
    'flash_tabs',
    'flash_debug',
    'flash_fbm',
    'flash_network',
    'flash_storage',
    'flash_config',
    'flash_export',
  ],
  full: [
    'flash_auto',
    'flash_navigate',
    'flash_snapshot',
    'flash_find',
    'flash_act',
    'flash_macro',
    'flash_extract',
    'flash_screenshot',
    'flash_tabs',
    'flash_debug',
    'flash_fbm',
    'flash_mouse',
    'flash_keyboard',
    'flash_window',
    'flash_screen',
    'flash_ui',
    'flash_ocr',
    'flash_clipboard',
    'flash_app',
    'flash_notify',
    'flash_watch',
    'flash_network',
    'flash_storage',
    'flash_config',
    'flash_export',
    'flash_eval',
    'flash_assert',
    'flash_visual_diff',
    'flash_browser',
    'flash_batch_tabs',
  ],
};

export function resolveEnabledTools(config: FlashConfig, pluginToolNames: string[] = []): Set<string> {
  const base = new Set<string>(TOOL_PRESET_MEMBERS[config.tools.preset]);
  for (const name of pluginToolNames) base.add(name);
  for (const name of config.tools.include) base.add(name);
  for (const name of config.tools.exclude) base.delete(name);
  return base;
}
