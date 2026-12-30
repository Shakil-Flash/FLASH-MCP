import type { MacroStep } from './schema.js';

function locatorExpr(target: string): string {
  const t = target.trim();
  if (t.startsWith('testid=')) {
    return `page.getByTestId(${JSON.stringify(t.slice(7).replace(/^["']|["']$/g, ''))})`;
  }
  if (t.startsWith('text=')) {
    return `page.getByText(${JSON.stringify(t.slice(5).replace(/^["']|["']$/g, ''))})`;
  }
  if (t.startsWith('role=')) {
    const m = t.match(/^role=([a-z0-9_-]+)(?:\[name=["']?(.+?)["']?\])?$/i);
    if (m) {
      const role = m[1].toLowerCase();
      const name = m[2];
      return name
        ? `page.getByRole(${JSON.stringify(role)}, { name: ${JSON.stringify(name)} })`
        : `page.getByRole(${JSON.stringify(role)})`;
    }
  }
  if (t.startsWith('xpath=')) {
    return `page.locator(${JSON.stringify(`xpath=${t.slice(6)}`)})`;
  }
  if (t.startsWith('css=')) {
    return `page.locator(${JSON.stringify(t.slice(4))})`;
  }
  return `page.locator(${JSON.stringify(t)})`;
}

function stringExpr(raw: string | undefined): string {
  const val = raw ?? '';
  if (/\{\{\s*[a-zA-Z0-9_.-]+\s*\}\}/.test(val)) {
    const escaped = val.replace(/`/g, '\\`').replace(/\$/g, '\\$').replace(/\{\{\s*([a-zA-Z0-9_.-]+)\s*\}\}/g, '${vars.$1}');
    return `\`${escaped}\``;
  }
  return JSON.stringify(val);
}

/**
 * Compiles a FLASH MCP macro / recorded history into a standalone Playwright
 * TypeScript test using `@playwright/test`.
 */
export function compileMacroToPlaywright(
  steps: MacroStep[],
  options: { name?: string; variables?: Record<string, unknown> } = {},
): string {
  const testName = options.name ?? 'flash recorded flow';
  const varsObj = options.variables ?? {};
  const lines: string[] = [
    `import { test, expect } from '@playwright/test';`,
    ``,
    `test(${JSON.stringify(testName)}, async ({ page }) => {`,
  ];

  if (Object.keys(varsObj).length > 0) {
    lines.push(`  const vars: Record<string, any> = ${JSON.stringify(varsObj, null, 2).replace(/\n/g, '\n  ')};`);
  } else {
    lines.push(`  const vars: Record<string, any> = {};`);
  }

  emitSteps(steps, lines, '  ');
  lines.push(`});`, ``);
  return lines.join('\n');
}

function emitSteps(steps: MacroStep[], lines: string[], indent: string): void {
  for (const s of steps) {
    const assign = s.saveAs ? `vars[${JSON.stringify(s.saveAs)}] = ` : '';
    switch (s.op) {
      case 'navigate':
        lines.push(`${indent}await page.goto(${stringExpr(s.url ?? s.value)});`);
        break;
      case 'click':
        lines.push(`${indent}await ${locatorExpr(s.target ?? 'body')}.click();`);
        break;
      case 'dblclick':
        lines.push(`${indent}await ${locatorExpr(s.target ?? 'body')}.dblclick();`);
        break;
      case 'right_click':
        lines.push(`${indent}await ${locatorExpr(s.target ?? 'body')}.click({ button: 'right' });`);
        break;
      case 'hover':
        lines.push(`${indent}await ${locatorExpr(s.target ?? 'body')}.hover();`);
        break;
      case 'fill':
        lines.push(`${indent}await ${locatorExpr(s.target ?? 'input')}.fill(${stringExpr(s.value)});`);
        if (s.submit) lines.push(`${indent}await ${locatorExpr(s.target ?? 'input')}.press('Enter');`);
        break;
      case 'type':
        lines.push(`${indent}await ${locatorExpr(s.target ?? 'input')}.pressSequentially(${stringExpr(s.value)});`);
        if (s.submit) lines.push(`${indent}await ${locatorExpr(s.target ?? 'input')}.press('Enter');`);
        break;
      case 'press':
        if (s.target) {
          lines.push(`${indent}await ${locatorExpr(s.target)}.press(${JSON.stringify(s.key ?? s.value ?? 'Enter')});`);
        } else {
          lines.push(`${indent}await page.keyboard.press(${JSON.stringify(s.key ?? s.value ?? 'Enter')});`);
        }
        break;
      case 'select':
        lines.push(
          `${indent}await ${locatorExpr(s.target ?? 'select')}.selectOption(${s.values ? JSON.stringify(s.values) : stringExpr(s.value)});`,
        );
        break;
      case 'check':
        lines.push(`${indent}await ${locatorExpr(s.target ?? 'input[type="checkbox"]')}.check();`);
        break;
      case 'uncheck':
        lines.push(`${indent}await ${locatorExpr(s.target ?? 'input[type="checkbox"]')}.uncheck();`);
        break;
      case 'clear':
        lines.push(`${indent}await ${locatorExpr(s.target ?? 'input')}.clear();`);
        break;
      case 'focus':
        lines.push(`${indent}await ${locatorExpr(s.target ?? 'input')}.focus();`);
        break;
      case 'scroll':
        if (s.target) {
          lines.push(`${indent}await ${locatorExpr(s.target)}.scrollIntoViewIfNeeded();`);
        } else {
          const dy = s.deltaY ?? (s.direction === 'up' ? -600 : 600);
          lines.push(`${indent}await page.mouse.wheel(${s.deltaX ?? 0}, ${dy});`);
        }
        break;
      case 'drag':
        lines.push(`${indent}await ${locatorExpr(s.target ?? '')}.dragTo(${locatorExpr(s.toTarget ?? '')});`);
        break;
      case 'upload':
        lines.push(`${indent}await ${locatorExpr(s.target ?? 'input[type="file"]')}.setInputFiles(${JSON.stringify(s.files ?? [])});`);
        break;
      case 'set_var':
        lines.push(`${indent}vars[${JSON.stringify(s.saveAs ?? 'v')}] = ${stringExpr(s.value)};`);
        break;
      case 'eval':
        lines.push(`${indent}${assign}await page.evaluate(() => (${s.expression ?? s.value ?? 'null'}));`);
        break;
      case 'wait_for':
        if (s.waitState === 'timeout') {
          lines.push(`${indent}await page.waitForTimeout(${Number(s.value ?? 500)});`);
        } else if (s.waitState === 'url') {
          lines.push(`${indent}await page.waitForURL(${stringExpr(s.value)});`);
        } else if (s.waitState === 'text') {
          lines.push(`${indent}await expect(page.getByText(${stringExpr(s.value)})).toBeVisible();`);
        } else if (s.waitState === 'idle') {
          lines.push(`${indent}await page.waitForLoadState('networkidle');`);
        } else if (s.target) {
          lines.push(
            `${indent}await ${locatorExpr(s.target)}.waitFor({ state: ${JSON.stringify(s.waitState === 'hidden' ? 'hidden' : 'visible')} });`,
          );
        }
        break;
      case 'assert':
        emitAssert(s, lines, indent);
        break;
      case 'if':
        lines.push(`${indent}// conditional: ${JSON.stringify(s.condition ?? {})}`);
        if (s.condition?.text) {
          lines.push(`${indent}if (await page.getByText(${stringExpr(s.condition.text)}).isVisible().catch(() => false)) {`);
        } else if (s.condition?.selector) {
          lines.push(`${indent}if (await ${locatorExpr(s.condition.selector)}.isVisible().catch(() => false)) {`);
        } else {
          lines.push(`${indent}if (true) {`);
        }
        if (s.then) emitSteps(s.then, lines, `${indent}  `);
        if (s.else?.length) {
          lines.push(`${indent}} else {`);
          emitSteps(s.else, lines, `${indent}  `);
        }
        lines.push(`${indent}}`);
        break;
      case 'repeat':
        lines.push(`${indent}for (let i = 0; i < ${s.times ?? 1}; i++) {`);
        if (s.steps) emitSteps(s.steps, lines, `${indent}  `);
        lines.push(`${indent}}`);
        break;
      case 'for_each':
        lines.push(
          `${indent}for (const ${s.itemVar ?? 'item'} of ${typeof s.items === 'string' ? `vars[${JSON.stringify(s.items)}] ?? []` : JSON.stringify(s.items ?? [])}) {`,
        );
        if (s.steps) emitSteps(s.steps, lines, `${indent}  `);
        lines.push(`${indent}}`);
        break;
      case 'extract':
        lines.push(`${indent}// extract (${s.extractKind ?? 'text'})`);
        lines.push(`${indent}${assign}await ${locatorExpr(s.target ?? 'body')}.innerText();`);
        break;
      case 'snapshot':
        lines.push(`${indent}${assign}await page.locator('body').ariaSnapshot();`);
        break;
      case 'dialog':
        lines.push(`${indent}// dialog handled via page.once('dialog', d => d.${s.accept === false ? 'dismiss' : 'accept'}(${s.promptText ? JSON.stringify(s.promptText) : ''}))`);
        break;
    }
  }
}

function emitAssert(s: MacroStep, lines: string[], indent: string): void {
  const kind = s.assertKind ?? 'visible';
  const exp = typeof s.expected === 'string' ? stringExpr(s.expected) : JSON.stringify(s.expected);
  switch (kind) {
    case 'visible':
      lines.push(`${indent}await expect(${locatorExpr(s.target ?? 'body')}).toBeVisible();`);
      break;
    case 'hidden':
      lines.push(`${indent}await expect(${locatorExpr(s.target ?? 'body')}).toBeHidden();`);
      break;
    case 'text':
      lines.push(`${indent}await expect(${locatorExpr(s.target ?? 'body')}).toContainText(${exp});`);
      break;
    case 'value':
      lines.push(`${indent}await expect(${locatorExpr(s.target ?? 'input')}).toHaveValue(${exp});`);
      break;
    case 'attr':
      lines.push(`${indent}await expect(${locatorExpr(s.target ?? 'body')}).toHaveAttribute(${JSON.stringify(s.attr ?? '')}, ${exp});`);
      break;
    case 'url':
      lines.push(`${indent}await expect(page).toHaveURL(new RegExp(${exp}));`);
      break;
    case 'title':
      lines.push(`${indent}await expect(page).toHaveTitle(new RegExp(${exp}));`);
      break;
    case 'count':
      lines.push(`${indent}await expect(${locatorExpr(s.target ?? '*')}).toHaveCount(${Number(s.expected ?? 0)});`);
      break;
    case 'js':
      lines.push(`${indent}expect(await page.evaluate(() => Boolean(${s.expression ?? s.expected ?? 'true'}))).toBe(true);`);
      break;
  }
}
