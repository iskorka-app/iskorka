import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';

import { launchApp } from './app.ts';
import type { LaunchedApp } from './app.ts';

let launched: LaunchedApp | undefined;

test.afterEach(async () => {
  await launched?.close();
  launched = undefined;
});

async function typeIntoEditor(window: Page, lines: string[]): Promise<void> {
  await window.getByTestId('code-editor').locator('.view-lines').click();
  for (const [index, line] of lines.entries()) {
    if (index > 0) await window.keyboard.press('Enter');
    await window.keyboard.type(line);
  }
}

const outputLine = (window: Page, line: number) => window.locator(`[data-testid="output-line"][data-line="${line}"]`);

test('should show console.log with all its arguments on its line', async ({}, testInfo) => {
  launched = await launchApp();
  const { window, errors } = launched;
  await typeIntoEditor(window, ["console.log('hi', 1 + 1)"]);
  await expect(outputLine(window, 1)).toHaveText('hi 2');
  await testInfo.attach('after', { body: await window.screenshot(), contentType: 'image/png' });
  expect(errors).toEqual([]);
});

test('should show console output from a timer about a second later', async () => {
  launched = await launchApp();
  const { window, errors } = launched;
  // Assigned, so the line shows only the console output and not the auto-logged Timeout object.
  await typeIntoEditor(window, ["const timer = setTimeout(() => console.log('late'), 1000)"]);
  const typedAt = Date.now();
  await expect(outputLine(window, 1)).toHaveText('late', { timeout: 5000 });
  expect(Date.now() - typedAt).toBeGreaterThanOrEqual(900);
  expect(errors).toEqual([]);
});

test('should show a value after a top-level await', async () => {
  launched = await launchApp();
  const { window, errors } = launched;
  await typeIntoEditor(window, ['await new Promise(r => setTimeout(r, 500))', "'done'"]);
  await expect(outputLine(window, 2)).toHaveText('done');
  expect(errors).toEqual([]);
});

test('should style warnings apart from logs', async ({}, testInfo) => {
  launched = await launchApp();
  const { window, errors } = launched;
  await typeIntoEditor(window, ["console.log('plain')", "console.warn('careful')"]);
  await expect(outputLine(window, 2).locator('.entry-level-warn')).toHaveText('careful');
  await expect(outputLine(window, 1).locator('.entry-level-warn')).toHaveCount(0);
  await testInfo.attach('after', { body: await window.screenshot(), contentType: 'image/png' });
  expect(errors).toEqual([]);
});
