export type LogLevel = 'debug' | 'info' | 'warn' | 'error' | 'silent';

const LEVEL_RANK: Record<LogLevel, number> = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
  silent: 99,
};

export interface Logger {
  level: LogLevel;
  debug(message: string, meta?: Record<string, unknown>): void;
  info(message: string, meta?: Record<string, unknown>): void;
  warn(message: string, meta?: Record<string, unknown>): void;
  error(message: string, meta?: Record<string, unknown>): void;
  child(scope: string): Logger;
}

/**
 * Strict stderr-only structured logger so MCP stdio stdout JSON-RPC frames
 * are never corrupted.
 */
export function createLogger(options: { level?: LogLevel; scope?: string; json?: boolean } = {}): Logger {
  const scope = options.scope;
  const json = options.json ?? false;

  const logger: Logger = {
    level: options.level ?? 'info',
    debug: (m, meta) => emit('debug', m, meta),
    info: (m, meta) => emit('info', m, meta),
    warn: (m, meta) => emit('warn', m, meta),
    error: (m, meta) => emit('error', m, meta),
    child: (childScope) =>
      createLogger({
        level: logger.level,
        scope: scope ? `${scope}:${childScope}` : childScope,
        json,
      }),
  };

  function emit(level: Exclude<LogLevel, 'silent'>, message: string, meta?: Record<string, unknown>): void {
    if (LEVEL_RANK[level] < LEVEL_RANK[logger.level]) return;
    const ts = new Date().toISOString();
    if (json) {
      const payload: Record<string, unknown> = { ts, level, msg: message };
      if (scope) payload.scope = scope;
      if (meta && Object.keys(meta).length > 0) payload.meta = meta;
      process.stderr.write(`${JSON.stringify(payload)}\n`);
      return;
    }
    const prefix = scope ? `[FLASH ${level.toUpperCase()} ${scope}]` : `[FLASH ${level.toUpperCase()}]`;
    const suffix = meta && Object.keys(meta).length > 0 ? ` ${safeStringify(meta)}` : '';
    process.stderr.write(`${prefix} ${message}${suffix}\n`);
  }

  return logger;
}

function safeStringify(value: unknown): string {
  try {
    return JSON.stringify(value);
  } catch {
    return '[unserializable]';
  }
}
