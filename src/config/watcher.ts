import fs from 'node:fs';
import path from 'node:path';
import type { Logger } from '../utils/logger.js';

export interface ConfigWatcher {
  close(): void;
}

/**
 * Lightweight debounced fs.watch config hot-reloader. Safe on Windows where
 * editors often emit duplicate rename/change events per save.
 */
export function watchConfigFile(
  filePath: string,
  onReload: () => Promise<void> | void,
  logger: Logger,
  debounceMs = 200,
): ConfigWatcher {
  const abs = path.resolve(filePath);
  if (!fs.existsSync(abs)) {
    return { close: () => {} };
  }
  let timer: NodeJS.Timeout | null = null;
  const watcher = fs.watch(abs, { persistent: false }, () => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      void Promise.resolve(onReload()).catch((err) => {
        logger.warn(`Config hot-reload failed for ${abs}`, { error: (err as Error).message });
      });
    }, debounceMs);
  });

  watcher.on('error', (err) => {
    logger.warn(`Config watcher error for ${abs}`, { error: err.message });
  });

  logger.info(`Watching config file for hot-reload: ${abs}`);
  return {
    close: () => {
      if (timer) clearTimeout(timer);
      watcher.close();
    },
  };
}
