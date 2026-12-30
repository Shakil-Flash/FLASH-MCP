import { z } from 'zod';

/**
 * Sample FLASH MCP plugin demonstrating:
 * - Custom MCP tool registration
 * - Site adapter registration (URL-matched hints + default mode)
 * - Lifecycle hook (beforeTool / onSnapshot)
 * - Built-in reusable macro registration
 */
export default {
  name: 'flash-sample-plugin',
  version: '1.0.0',
  description: 'Reference plugin adding a page summary tool, site adapter, and macro.',
  setup(api) {
    api.registerTool({
      name: 'flash_page_stats',
      description: 'Return fast DOM statistics (word count, images, links, headings) for the active tab.',
      inputSchema: {
        includeHeadings: z.boolean().optional(),
      },
      async handler(args, ctx) {
        const tab = await ctx.ensureTab();
        const res = await tab.session.send('Runtime.evaluate', {
          expression: `({
            url: location.href,
            title: document.title,
            words: (document.body?.innerText || '').trim().split(/\\s+/).filter(Boolean).length,
            links: document.querySelectorAll('a[href]').length,
            images: document.querySelectorAll('img').length,
            buttons: document.querySelectorAll('button').length,
            inputs: document.querySelectorAll('input,select,textarea').length,
            ${args.includeHeadings ? "headings: Array.from(document.querySelectorAll('h1,h2,h3')).map(h => h.innerText.trim())," : ''}
          })`,
          returnByValue: true,
        });
        return res.result?.value ?? {};
      },
    });

    api.registerSiteAdapter({
      name: 'github-repo',
      urlPattern: '*github.com/*',
      defaultSnapshotMode: 'compact',
      hints: 'GitHub page detected: prefer markdown extraction for README content.',
    });

    api.registerMacro({
      name: 'scroll-top-and-title',
      description: 'Jump to the top of the page and capture the document title.',
      steps: [
        { op: 'scroll', direction: 'top' },
        { op: 'eval', expression: 'document.title', saveAs: 'title' },
      ],
    });

    api.registerHook('afterTool', ({ tool, durationMs, ok }) => {
      api.logger.debug(`tool=${tool} ok=${ok} ms=${durationMs}`);
    });
  },
};
