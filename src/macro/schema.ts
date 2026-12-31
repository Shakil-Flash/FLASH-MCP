import { z } from 'zod';

export const ConditionSpecSchema = z.object({
  selector: z.string().optional(),
  text: z.string().optional(),
  urlContains: z.string().optional(),
  js: z.string().optional(),
  varEquals: z.object({ name: z.string(), value: z.unknown() }).optional(),
  not: z.boolean().optional(),
});

export interface MacroStep {
  op:
    | 'navigate'
    | 'click'
    | 'dblclick'
    | 'right_click'
    | 'hover'
    | 'fill'
    | 'type'
    | 'press'
    | 'select'
    | 'check'
    | 'uncheck'
    | 'clear'
    | 'focus'
    | 'scroll'
    | 'drag'
    | 'upload'
    | 'dialog'
    | 'wait_for'
    | 'assert'
    | 'extract'
    | 'eval'
    | 'snapshot'
    | 'set_var'
    | 'if'
    | 'repeat'
    | 'for_each'
    | 'os_window'
    | 'os_mouse'
    | 'os_keyboard'
    | 'os_clipboard'
    | 'os_app'
    | 'os_notify';
  target?: string;
  toTarget?: string;
  url?: string;
  value?: string;
  values?: string[];
  key?: string;
  expression?: string;
  direction?: 'up' | 'down' | 'left' | 'right' | 'top' | 'bottom';
  deltaX?: number;
  deltaY?: number;
  files?: string[];
  accept?: boolean;
  promptText?: string;
  submit?: boolean;
  clearFirst?: boolean;
  waitState?: 'visible' | 'hidden' | 'attached' | 'text' | 'url' | 'idle' | 'js' | 'load' | 'timeout';
  assertKind?: 'visible' | 'hidden' | 'text' | 'value' | 'url' | 'count' | 'attr' | 'title' | 'js';
  attr?: string;
  expected?: string | number | boolean;
  extractKind?: 'markdown' | 'links' | 'tables' | 'forms' | 'meta' | 'schema' | 'text' | 'html';
  itemSelector?: string;
  fields?: Record<string, string>;
  snapshotMode?: 'compact' | 'interactive' | 'full' | 'a11y' | 'markdown' | 'json';
  saveAs?: string;
  retries?: number;
  onError?: 'stop' | 'continue';
  timeoutMs?: number;
  condition?: z.infer<typeof ConditionSpecSchema>;
  then?: MacroStep[];
  else?: MacroStep[];
  times?: number;
  items?: string | unknown[];
  itemVar?: string;
  steps?: MacroStep[];
}

export const MacroStepSchema: z.ZodType<MacroStep> = z.lazy(() =>
  z.object({
    op: z.enum([
      'navigate',
      'click',
      'dblclick',
      'right_click',
      'hover',
      'fill',
      'type',
      'press',
      'select',
      'check',
      'uncheck',
      'clear',
      'focus',
      'scroll',
      'drag',
      'upload',
      'dialog',
      'wait_for',
      'assert',
      'extract',
      'eval',
      'snapshot',
      'set_var',
      'if',
      'repeat',
      'for_each',
      'os_window',
      'os_mouse',
      'os_keyboard',
      'os_clipboard',
      'os_app',
      'os_notify',
    ]),
    target: z.string().optional(),
    toTarget: z.string().optional(),
    url: z.string().optional(),
    value: z.string().optional(),
    values: z.array(z.string()).optional(),
    key: z.string().optional(),
    expression: z.string().optional(),
    direction: z.enum(['up', 'down', 'left', 'right', 'top', 'bottom']).optional(),
    deltaX: z.number().optional(),
    deltaY: z.number().optional(),
    files: z.array(z.string()).optional(),
    accept: z.boolean().optional(),
    promptText: z.string().optional(),
    submit: z.boolean().optional(),
    clearFirst: z.boolean().optional(),
    waitState: z.enum(['visible', 'hidden', 'attached', 'text', 'url', 'idle', 'js', 'load', 'timeout']).optional(),
    assertKind: z.enum(['visible', 'hidden', 'text', 'value', 'url', 'count', 'attr', 'title', 'js']).optional(),
    attr: z.string().optional(),
    expected: z.union([z.string(), z.number(), z.boolean()]).optional(),
    extractKind: z.enum(['markdown', 'links', 'tables', 'forms', 'meta', 'schema', 'text', 'html']).optional(),
    itemSelector: z.string().optional(),
    fields: z.record(z.string()).optional(),
    snapshotMode: z.enum(['compact', 'interactive', 'full', 'a11y', 'markdown', 'json']).optional(),
    saveAs: z.string().optional(),
    retries: z.number().int().min(0).max(5).optional(),
    onError: z.enum(['stop', 'continue']).optional(),
    timeoutMs: z.number().int().min(100).max(120000).optional(),
    condition: ConditionSpecSchema.optional(),
    then: z.array(MacroStepSchema).optional(),
    else: z.array(MacroStepSchema).optional(),
    times: z.number().int().min(0).max(50).optional(),
    items: z.union([z.string(), z.array(z.unknown())]).optional(),
    itemVar: z.string().optional(),
    steps: z.array(MacroStepSchema).optional(),
  }),
);

/**
 * Flat, `$ref`-free and `anyOf`-free step schema used for MCP tool advertisement
 * so strict JSON Schema validators (Gemini/Antigravity/Claude/OpenAI) always accept
 * `flash_macro`. Runtime execution validates recursively with `MacroStepSchema`.
 */
export const MacroStepToolSchema = z.object({
  op: z.enum([
    'navigate',
    'click',
    'dblclick',
    'right_click',
    'hover',
    'fill',
    'type',
    'press',
    'select',
    'check',
    'uncheck',
    'clear',
    'focus',
    'scroll',
    'drag',
    'upload',
    'dialog',
    'wait_for',
    'assert',
    'extract',
    'eval',
    'snapshot',
    'set_var',
    'if',
    'repeat',
    'for_each',
    'os_window',
    'os_mouse',
    'os_keyboard',
    'os_clipboard',
    'os_app',
    'os_notify',
  ]),
  target: z.string().optional(),
  toTarget: z.string().optional(),
  url: z.string().optional(),
  value: z.string().optional(),
  values: z.array(z.string()).optional(),
  key: z.string().optional(),
  expression: z.string().optional(),
  direction: z.enum(['up', 'down', 'left', 'right', 'top', 'bottom']).optional(),
  deltaX: z.number().optional(),
  deltaY: z.number().optional(),
  files: z.array(z.string()).optional(),
  accept: z.boolean().optional(),
  promptText: z.string().optional(),
  submit: z.boolean().optional(),
  clearFirst: z.boolean().optional(),
  waitState: z.enum(['visible', 'hidden', 'attached', 'text', 'url', 'idle', 'js', 'load', 'timeout']).optional(),
  assertKind: z.enum(['visible', 'hidden', 'text', 'value', 'url', 'count', 'attr', 'title', 'js']).optional(),
  attr: z.string().optional(),
  expected: z.union([z.string(), z.number(), z.boolean()]).optional(),
  extractKind: z.enum(['markdown', 'links', 'tables', 'forms', 'meta', 'schema', 'text', 'html']).optional(),
  itemSelector: z.string().optional(),
  fields: z.record(z.string()).optional(),
  snapshotMode: z.enum(['compact', 'interactive', 'full', 'a11y', 'markdown', 'json']).optional(),
  saveAs: z.string().optional(),
  retries: z.number().int().min(0).max(5).optional(),
  onError: z.enum(['stop', 'continue']).optional(),
  timeoutMs: z.number().int().min(100).max(120000).optional(),
  condition: ConditionSpecSchema.optional(),
  then: z.array(z.record(z.unknown())).optional().describe('Nested macro steps executed when condition is true'),
  else: z.array(z.record(z.unknown())).optional().describe('Nested macro steps executed when condition is false'),
  times: z.number().int().min(0).max(50).optional(),
  items: z.array(z.unknown()).optional().describe('Literal array for for_each (or use itemsVar to reference a variable)'),
  itemsVar: z.string().optional().describe('Variable name holding array for for_each'),
  itemVar: z.string().optional(),
  steps: z.array(z.record(z.unknown())).optional().describe('Nested macro steps for repeat/for_each'),
});

export const SavedMacroSchema = z.object({
  name: z.string().min(1).max(80).regex(/^[a-zA-Z0-9._-]+$/),
  description: z.string().optional(),
  variables: z.record(z.unknown()).optional(),
  steps: z.array(MacroStepSchema).min(1),
  createdAt: z.number().optional(),
  updatedAt: z.number().optional(),
});

export type SavedMacro = z.infer<typeof SavedMacroSchema>;
export type ConditionSpec = z.infer<typeof ConditionSpecSchema>;
