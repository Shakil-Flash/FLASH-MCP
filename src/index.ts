export { FLASH_MCP_DESCRIPTION, FLASH_MCP_DISPLAY_NAME, FLASH_MCP_NAME, FLASH_MCP_VERSION } from './version.js';
export { DEFAULT_CONFIG, PERFORMANCE_PRESETS, TOOL_PRESET_MEMBERS, resolveEnabledTools } from './config/defaults.js';
export { applyConfigPatch, applyPerformancePreset, applyToolPreset, atomicWriteJson, loadConfig } from './config/loader.js';
export { FlashConfigSchema } from './config/schema.js';
export type {
  BlockCategory,
  FlashConfig,
  FlashConfigPatch,
  InteractionMode,
  OutputFormat,
  PerformanceProfile,
  PostActionSnapshot,
  SnapshotMode,
  ToolPreset,
} from './config/schema.js';
export { CdpClient } from './engine/cdp-client.js';
export { discoverBrowsers, pickBestBrowser } from './engine/browser-finder.js';
export {
  discoverBrowserProfiles,
  findFreeDebugPort,
  launchBrowserProfile,
  matchBrowserProfile,
  parseLocalStateProfiles,
} from './engine/profiles.js';
export type { BrowserBrand, BrowserProfileInfo, LaunchProfileResult } from './engine/profiles.js';
export { BrowserManager } from './engine/browser-manager.js';
export { FlashTab } from './engine/tab.js';
export { TabPool } from './engine/tab-pool.js';
export { SecurityGuard, isPrivateOrReservedHost } from './security/guard.js';
export { captureSnapshot } from './snapshot/builder.js';
export { diffSnapshots } from './snapshot/diff.js';
export { formatSnapshot } from './snapshot/formatter.js';
export { RefStore } from './snapshot/ref-store.js';
export { extractData, extractMarkdownInPage } from './extract/extractor.js';
export { executeAction } from './actions/interact.js';
export { CURSOR_BOOTSTRAP_SCRIPT, animateVisualCursor } from './actions/cursor.js';
export { dismissBenignPopups, isModalSafeToDismiss } from './actions/popups.js';
export { detectHumanHandoffWall, detectPlaceholderLinks, runDeployCheck, runSiteAudit, scoreYouTubeCandidate } from './mcp/recipes.js';
export { executeOsMouse, interpolateMousePath } from './actions/os-mouse.js';
export { executeOsKeyboard, parseHotkeyChord } from './actions/os-keyboard.js';
export { executeOsWindow, matchWindowCandidate } from './actions/os-window.js';
export { clampCaptureRegion, executeOsScreen } from './actions/os-screen.js';
export { executeOsUi, formatUiTree, resolveUiRef } from './actions/os-ui.js';
export { executeOsOcr, findOcrMatches } from './actions/os-ocr.js';
export { executeOsClipboard } from './actions/os-clipboard.js';
export { executeOsApp } from './actions/os-app.js';
export { executeOsNotify, releaseAllModifierKeys } from './actions/os-notify.js';
export { generateAuditHtmlReport, saveAuditHtmlReport } from './diagnostics/html-report.js';
export { deleteMockProfile, listMockProfiles, loadMockProfile, saveMockProfile } from './network/mock-store.js';
export { appendAuditLog, checkDesktopAppPolicy, readRecentAuditEntries } from './security/audit-log.js';
export { WatchManager } from './mcp/watcher.js';
export { resolveElement } from './actions/resolver.js';
export { waitForCondition } from './actions/waiter.js';
export { runAssertion, runMacro, interpolateTemplate } from './macro/runner.js';
export { MacroStore } from './macro/store.js';
export { exportHar, getNetworkBody, networkEntryToCurl, queryNetwork, querySseEvents, queryWsFrames } from './network/monitor.js';
export { addNetworkRule, clearNetworkRules, removeNetworkRule, setBlockedCategories } from './network/interceptor.js';
export { collectPerfMetrics } from './diagnostics/perf.js';
export { runPageAudit } from './diagnostics/audit.js';
export { compareScreenshotsInBrowser } from './diagnostics/visual-diff.js';
export { exportMhtml, exportPdf } from './export/exporter.js';
export { compileMacroToPlaywright } from './macro/codegen.js';
export { resolveOriginPolicy } from './config/origin-rules.js';
export { watchConfigFile } from './config/watcher.js';
export { detectSuspiciousText, stripSuspiciousLines, wrapUntrustedContent } from './security/sanitizer.js';
export { applyTokenBudget, collapseRepeatedNodes, findNodes } from './snapshot/budget.js';
export { ensureExtensionBridgeRunning, startExtensionBridge } from './bridge/server.js';
export { FbmClient, loadFbmConfig } from './bridge/fbm-client.js';
export { buildDashboardState, handleDashboardRequest, startStandaloneDashboard } from './dashboard/server.js';
export { PluginManager } from './plugins/manager.js';
export type { FlashHooks, FlashPlugin, FlashPluginAPI, PluginToolDefinition, SiteAdapter } from './plugins/types.js';
export { FlashRuntime } from './mcp/runtime.js';
export { decryptCheckpoint, deleteVaultEntry, encryptCheckpoint, listVaultEntries, loadVaultEntry, saveVaultEntry } from './state/vault.js';
export { createFlashMcpServer } from './mcp/server.js';
export { startStdioServer } from './transports/stdio.js';
export { startHttpServer } from './transports/http.js';
export { FlashError, asFlashError } from './utils/errors.js';
export { createLogger } from './utils/logger.js';
