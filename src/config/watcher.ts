import fs from 'node:fs';
import path from 'node:path';
import type { Logger } from '../utils/logger.js';

export interface ConfigWatcher {
  close(): void;
}

/**
 * Lightweight debounced parent-directory fs.watch config hot-reloader.
 * Watches the parent directory filtered by basename so atomic `.tmp -> rename`
 * saves on Windows never detach the watcher handle.
 */
export function watchConfigFile(
  filePath: string,
  onReload: () => Promise<void> | void,
  logger: Logger,
  debounceMs = 200,
): ConfigWatcher {
  const abs = path.resolve(filePath);
  const dir = path.dirname(abs);
  const base = path.basename(abs);
  const matchName = (name?: string | Buffer | null): boolean => {
    if (!name) return true;
    const s = name.toString();
    return process.platform === 'win32' ? s.toLowerCase() === base.toLowerCase() : s === base;
  };
  if (!fs.existsSync(dir)) {
    return { close: () => {} };
  }
  let timer: NodeJS.Timeout | null = null;
  const watcher = fs.watch(dir, { persistent: false }, (_eventType, filename) => {
    if (!matchName(filename)) return;
    if (!fs.existsSync(abs)) return;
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
