import { winInputHelper } from './win-helper.js';

export async function executeOsNotify(input: {
  title?: string;
  message: string;
  durationMs?: number;
  speak?: boolean;
}): Promise<Record<string, unknown>> {
  return winInputHelper.call('notify', {
    title: input.title ?? 'FLASH MCP',
    message: input.message,
    durationMs: input.durationMs ?? 4000,
    speak: Boolean(input.speak),
  });
}

export async function releaseAllModifierKeys(): Promise<Record<string, unknown>> {
  return winInputHelper.call('release_keys', {});
}
