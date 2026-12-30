import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { FLASH_MCP_NAME, FLASH_MCP_VERSION } from '../version.js';
import { registerPrompts } from './prompts.js';
import { registerResources } from './resources.js';
import type { FlashRuntime } from './runtime.js';
import { registerAllTools } from './tools.js';

export interface FlashMcpServerHandle {
  server: McpServer;
  registeredTools: string[];
}

export function createFlashMcpServer(runtime: FlashRuntime): FlashMcpServerHandle {
  const server = new McpServer({
    name: FLASH_MCP_NAME,
    version: FLASH_MCP_VERSION,
  });

  const registeredTools = registerAllTools(server, runtime);
  registerResources(server, runtime);
  registerPrompts(server);

  return { server, registeredTools };
}
