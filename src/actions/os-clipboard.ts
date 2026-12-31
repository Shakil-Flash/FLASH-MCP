import { winInputHelper } from './win-helper.js';

export type OsClipboardAction = 'get_text' | 'set_text' | 'get_html' | 'has_image' | 'clear';

export async function executeOsClipboard(input: {
  action: OsClipboardAction;
  text?: string;
}): Promise<Record<string, unknown>> {
  return winInputHelper.call('clipboard', { action: input.action, text: input.text ?? '' });
}
