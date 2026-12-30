import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { FlashRuntime } from './runtime.js';

export function registerResources(server: McpServer, runtime: FlashRuntime): void {
  const jsonResource = (name: string, uri: string, description: string, provider: () => Promise<unknown> | unknown) => {
    server.registerResource(name, uri, { description, mimeType: 'application/json' }, async () => {
      const data = await provider();
      return {
        contents: [
          {
            uri,
            mimeType: 'application/json',
            text: JSON.stringify(data, null, 2),
          },
        ],
      };
    });
  };

  jsonResource('flash-status', 'flash://status', 'Live FLASH MCP browser status and telemetry summary', () => ({
    connected: runtime.browser.isConnected,
    browser: runtime.browser.getInfo(),
    activeTab: runtime.tabs.getActiveTabIfExists()?.id ?? null,
    telemetry: runtime.getTelemetrySummary(),
    plugins: runtime.plugins.listPlugins(),
  }));

  jsonResource('flash-tabs', 'flash://tabs', 'Open browser tabs and isolated contexts', async () => ({
    tabs: await runtime.tabs.listTabs(),
    contexts: runtime.tabs.listContexts(),
  }));

  jsonResource('flash-macros', 'flash://macros', 'Saved reusable FLASH MCP macros', () => runtime.macros.list());

  jsonResource('flash-network', 'flash://network/recent', 'Recent redacted network requests for active tab', () => {
    const tab = runtime.tabs.getActiveTabIfExists();
    return tab ? tab.networkEntries.slice(-50) : [];
  });

  jsonResource('flash-console', 'flash://console/recent', 'Recent console and JS error entries for active tab', () => {
    const tab = runtime.tabs.getActiveTabIfExists();
    return tab ? tab.consoleEntries.slice(-50) : [];
  });

  jsonResource('flash-config', 'flash://config', 'Active effective FLASH MCP configuration', () => runtime.config);
}
