import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import type { FlashRuntime } from '../mcp/runtime.js';
import { createFlashMcpServer } from '../mcp/server.js';

export async function startStdioServer(runtime: FlashRuntime): Promise<void> {
  await runtime.initialize();
  const { server, registeredTools } = createFlashMcpServer(runtime);
  const transport = new StdioServerTransport();

  const cleanup = async () => {
    await runtime.shutdown();
    process.exit(0);
  };
  process.once('SIGINT', () => void cleanup());
  process.once('SIGTERM', () => void cleanup());

  await server.connect(transport);
  runtime.logger.info(`FLASH MCP stdio ready (${registeredTools.length} tools, profile=${runtime.config.performance.profile}, preset=${runtime.config.tools.preset})`);
}
