import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import type { OutputFormat } from '../config/schema.js';
import { asFlashError } from '../utils/errors.js';
import { truncate } from '../utils/redact.js';
import { estimateTokens } from '../utils/tokens.js';

export interface ToolResponseMeta {
  tool: string;
  durationMs: number;
  cdpCalls: number;
  url?: string;
  tokens?: number;
}

export function formatSuccess(
  payload: {
    summary: string;
    data?: unknown;
    extraText?: string;
    image?: { base64: string; mimeType: string };
  },
  options: {
    format: OutputFormat;
    includeTelemetry: boolean;
    maxResponseChars: number;
    meta: ToolResponseMeta;
  },
): CallToolResult {
  const content: CallToolResult['content'] = [];
  let text: string;

  if (options.format === 'json') {
    const obj: Record<string, unknown> = {
      ok: true,
      summary: payload.summary,
      ...(payload.data !== undefined ? { data: payload.data } : {}),
      ...(payload.extraText ? { text: payload.extraText } : {}),
      ...(options.includeTelemetry ? { meta: options.meta } : {}),
    };
    text = JSON.stringify(obj);
  } else if (options.format === 'hybrid') {
    const header = options.includeTelemetry
      ? `${payload.summary} [${options.meta.durationMs}ms | ${options.meta.cdpCalls} cdp]`
      : payload.summary;
    const parts = [header];
    if (payload.extraText) parts.push(payload.extraText);
    if (payload.data !== undefined) {
      parts.push(typeof payload.data === 'string' ? payload.data : JSON.stringify(payload.data));
    }
    text = parts.join('\n');
  } else {
    // compact-text (default, lowest LLM tokens!)
    const header = options.includeTelemetry
      ? `${payload.summary} (${options.meta.durationMs}ms, ${options.meta.cdpCalls} cdp)`
      : payload.summary;
    const parts = [header];
    if (payload.extraText) parts.push(payload.extraText);
    if (payload.data !== undefined && !payload.extraText) {
      parts.push(typeof payload.data === 'string' ? payload.data : JSON.stringify(payload.data, null, 2));
    }
    text = parts.join('\n\n');
  }

  const trimmed = truncate(text, options.maxResponseChars);
  options.meta.tokens = estimateTokens(trimmed.text);
  content.push({ type: 'text', text: trimmed.text });

  if (payload.image) {
    content.push({
      type: 'image',
      data: payload.image.base64,
      mimeType: payload.image.mimeType,
    });
  }

  return { content };
}

export function formatError(err: unknown, tool: string, durationMs: number): CallToolResult {
  const ferr = asFlashError(err);
  const lines = [
    `[FLASH ERROR ${ferr.code}] ${tool} failed (${durationMs}ms): ${ferr.message}`,
  ];
  if (ferr.hint) lines.push(`Hint: ${ferr.hint}`);
  if (ferr.details) lines.push(`Details: ${JSON.stringify(ferr.details)}`);
  return {
    isError: true,
    content: [{ type: 'text', text: lines.join('\n') }],
  };
}
