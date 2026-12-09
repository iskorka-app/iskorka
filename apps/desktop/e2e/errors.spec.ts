import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';

import { launchApp } from './app.ts';
import type { LaunchedApp } from './app.ts';

let launched: LaunchedApp | undefined;

test.afterEach(async () => {
  await launched?.close();
  launched = undefined;
});

async function typeLines(window: Page, lines: string[]): Promise<void> {
  await window.getByTestId('code-editor').locator('.view-lines').click();
  for (const [index, line] of lines.entries()) {
    if (index > 0) await window.keyboard.press('Enter');
    await window.keyboard.type(line);
  }
}

const outputLine = (window: Page, line: number) => window.locator(`[data-testid="output-line"][data-line="${line}"]`);
const output = (window: Page) => window.getByTestId('output-pane').locator('.output');

test('should keep the previous entries dimmed while the code does not parse', async ({}, testInfo) => {
  launched = await launchApp();
  const { window, errors } = launched;
  await typeLines(window, ['1 + 2']);
  await expect(outputLine(window, 1)).toHaveText('3');
  await expect(output(window)).toHaveAttribute('data-stale', 'false');

  await window.keyboard.press('Enter');
  await window.keyboard.type('const a =');

  await expect(output(window)).toHaveAttribute('data-stale', 'true');
  await expect(outputLine(window, 1)).toHaveText('3');
  await expect(outputLine(window, 2).getByTestId('line-error')).toBeVisible();
  await testInfo.attach('stale', { body: await window.screenshot(), contentType: 'image/png' });

  await window.keyboard.type(' 5');
  await expect(output(window)).toHaveAttribute('data-stale', 'false');
  await expect(outputLine(window, 2)).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('should show a runtime error on its line and drop entries after it', async ({}, testInfo) => {
  launched = await launchApp();
  const { window, errors } = launched;
  await typeLines(window, ['const x = 1', 'x', '', '', 'x + 1']);
  await expect(outputLine(window, 2)).toHaveText('1');
  await expect(outputLine(window, 5)).toHaveText('2');

  await window.keyboard.press('ArrowUp');
  await window.keyboard.press('ArrowUp');
  await window.keyboard.type("throw new Error('boom')");

  await expect(outputLine(window, 3).getByTestId('line-error')).toHaveText('Error: boom');
  await expect(outputLine(window, 2)).toHaveText('1');
  await expect(outputLine(window, 5)).toHaveCount(0);
  // The TypeScript worker may underline the unreachable code after the throw as well.
  await expect(window.getByTestId('code-editor').locator('.squiggly-error').first()).toBeVisible();
  await testInfo.attach('runtime-error', { body: await window.screenshot(), contentType: 'image/png' });
  expect(errors).toEqual([]);
});

test('should show an unhandled rejection as an error on its line', async () => {
  launched = await launchApp();
  const { window, errors } = launched;
  await typeLines(window, ["Promise.reject(new Error('nope'))"]);
  await expect(outputLine(window, 1).getByTestId('line-error')).toContainText('Error: nope');
  expect(errors).toEqual([]);
});

// Reported by the user (manual check of 2026-11-25): a long error was cut off
// on its line, and unlike a value it could not be opened to read it whole.
test('should open the whole error with its stack in the inspector on click', async ({}, testInfo) => {
  launched = await launchApp();
  const { window, errors } = launched;
  await typeLines(window, ["const fail = () => { throw new Error('boom ' + 'x'.repeat(300) + ' end') }", 'fail()']);
  const lineError = outputLine(window, 1).getByTestId('line-error');
  await expect(lineError).toContainText('Error: boom xxx');

  await lineError.click();
  const inspector = window.getByTestId('value-inspector');
  await expect(inspector).toContainText('Line 1');
  await expect(inspector.getByTestId('inspected-error')).toContainText(`Error: boom ${'x'.repeat(300)} end`);
  await expect(inspector.getByTestId('inspected-error-stack')).toContainText('at fail');
  await testInfo.attach('error in the inspector', { body: await window.screenshot(), contentType: 'image/png' });
  expect(errors).toEqual([]);
});

// Reported by the user: a console call followed by a line that starts with a
// parenthesis showed the instrumentation's helper name in the error.
test('should name the console call, not the instrumentation, when its result is called', async () => {
  launched = await launchApp();
  const { window } = launched;
  await typeLines(window, ['const items = [12, 7]', "console.log('items', items.length)", '({ total: 19 })']);
  const lineError = window.locator('[data-testid="line-error"]');
  await expect(lineError).toHaveText('TypeError: console.log(...) is not a function');
});
