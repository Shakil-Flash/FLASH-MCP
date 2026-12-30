import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';

/**
 * Registers reusable guided MCP Prompts so any compatible AI client gets
 * one-click workflows for audits, deploy checks, media playback, and desktop tasks.
 */
export function registerPrompts(server: McpServer): string[] {
  const registered: string[] = [];

  server.registerPrompt(
    'audit-site',
    {
      description: 'Run a full desktop + mobile site audit (perf, assets, A11y/SEO, placeholder links, console/network errors, /admin probe).',
      argsSchema: { url: z.string().describe('Target URL to audit') },
    },
    async ({ url }) => ({
      messages: [
        {
          role: 'user',
          content: {
            type: 'text',
            text: `Run flash_auto(task="site_audit", url="${url}") and present a prioritized roadmap of fixes ranked by impact.`,
          },
        },
      ],
    }),
  );
  registered.push('audit-site');

  server.registerPrompt(
    'verify-deploy',
    {
      description: 'Verify a live production deployment returns HTTP 200 with zero console or network errors.',
      argsSchema: {
        url: z.string().describe('Deployed URL to verify'),
        expectedText: z.string().optional().describe('Optional text expected on the page'),
      },
    },
    async ({ url, expectedText }) => ({
      messages: [
        {
          role: 'user',
          content: {
            type: 'text',
            text: `Run flash_auto(task="deploy_check", url="${url}"${expectedText ? `, expectedText="${expectedText}"` : ''}) and report status, load time, and any errors.`,
          },
        },
      ],
    }),
  );
  registered.push('verify-deploy');

  server.registerPrompt(
    'play-media',
    {
      description: 'Find and play the best full episode or official song on YouTube (filtering out reviews/rankings/Shorts).',
      argsSchema: {
        query: z.string().describe('Song, drama, or movie query'),
        browser: z.string().optional().describe('Optional browser/profile to launch (Chrome, Brave, Edge)'),
      },
    },
    async ({ query, browser }) => ({
      messages: [
        {
          role: 'user',
          content: {
            type: 'text',
            text: `${browser ? `First launch or attach ${browser} with flash_browser(action="launch_profile"), then ` : ''}run flash_auto(task="play_media", query="${query}") and confirm playback is unpaused.`,
          },
        },
      ],
    }),
  );
  registered.push('play-media');

  server.registerPrompt(
    'compare-tabs',
    {
      description: 'Extract markdown from multiple URLs concurrently and synthesize a side-by-side comparison.',
      argsSchema: { urls: z.string().describe('Comma-separated URLs to compare') },
    },
    async ({ urls }) => ({
      messages: [
        {
          role: 'user',
          content: {
            type: 'text',
            text: `Use flash_batch_tabs on [${urls}] with extractKind="markdown" and summarize key differences in a table.`,
          },
        },
      ],
    }),
  );
  registered.push('compare-tabs');

  server.registerPrompt(
    'desktop-task',
    {
      description: 'Execute a native Windows desktop task using window focusing, UI Automation refs, mouse, and keyboard.',
      argsSchema: { goal: z.string().describe('Desktop task description') },
    },
    async ({ goal }) => ({
      messages: [
        {
          role: 'user',
          content: {
            type: 'text',
            text: `Inspect open windows with flash_window(action="list"), focus the target window with flash_window(action="focus"), prefer flash_ui(@uN refs) over blind coordinates, verify visually with flash_screen, and accomplish: ${goal}`,
          },
        },
      ],
    }),
  );
  registered.push('desktop-task');

  server.registerPrompt(
    'record-workflow',
    {
      description: 'Guide recording a browser workflow in the FLASH MCP Bridge popup and saving it as a reusable macro.',
      argsSchema: { name: z.string().describe('Macro name to save') },
    },
    async ({ name }) => ({
      messages: [
        {
          role: 'user',
          content: {
            type: 'text',
            text: `Explain clicking "● Record" in the FLASH MCP Bridge extension popup, then fetch recorded steps from http://127.0.0.1:3849/recordings, redact any secrets, and save as macro "${name}" using flash_macro.`,
          },
        },
      ],
    }),
  );
  registered.push('record-workflow');

  return registered;
}
