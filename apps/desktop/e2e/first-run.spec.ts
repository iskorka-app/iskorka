import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';

import { launchApp } from './app.ts';
import type { LaunchedApp } from './app.ts';

let launched: LaunchedApp | undefined;

test.afterEach(async () => {
  await launched?.close();
  launched = undefined;
});

async function typeIntoEditor(window: Page, text: string): Promise<void> {
  await window.getByTestId('code-editor').locator('.view-lines').click();
  await window.keyboard.type(text);
}

const outputLine = (window: Page, line: number) => window.locator(`[data-testid="output-line"][data-line="${line}"]`);

test('should show the value of 1 + 2 opposite line 1', async ({}, testInfo) => {
  launched = await launchApp();
  const { window, errors } = launched;
  await testInfo.attach('before', { body: await window.screenshot(), contentType: 'image/png' });

  await typeIntoEditor(window, '1 + 2');

  await expect(outputLine(window, 1)).toHaveText('3');
  await testInfo.attach('after', { body: await window.screenshot(), contentType: 'image/png' });
  expect(errors).toEqual([]);
});

test('should show an array opposite the line that names it', async ({}, testInfo) => {
  launched = await launchApp();
  const { window, errors } = launched;

  await typeIntoEditor(window, 'const a = [1,2,3].map(x => x * 2)');
  await window.keyboard.press('Enter');
  await window.keyboard.type('a');

  await expect(outputLine(window, 2)).toHaveText('[2, 4, 6]');
  await expect(outputLine(window, 1)).toHaveCount(0);
  await testInfo.attach('after', { body: await window.screenshot(), contentType: 'image/png' });
  expect(errors).toEqual([]);
});

test('should keep entries opposite their lines after scrolling the editor', async ({}, testInfo) => {
  launched = await launchApp();
  const { window, errors } = launched;
  const lineCount = 60;
  await typeIntoEditor(window, Array.from({ length: lineCount }, (_, index) => `${index + 1} * 10`).join('\n'));
  await expect(outputLine(window, lineCount)).toHaveText(String(lineCount * 10));

  await window.getByTestId('code-editor').hover();
  await window.mouse.wheel(0, 400);
  const probeLine = 40;
  const codeLine = window.getByTestId('code-editor').locator('.view-line', { hasText: `${probeLine} * 10` });
  await expect(codeLine).toBeVisible();

  await expect
    .poll(async () => {
      const editorBox = await codeLine.boundingBox();
      const outputBox = await outputLine(window, probeLine).boundingBox();
      return editorBox && outputBox ? Math.abs(editorBox.y - outputBox.y) : Number.POSITIVE_INFINITY;
    })
    .toBeLessThanOrEqual(1);
  await expect(outputLine(window, probeLine)).toHaveText('400');
  await testInfo.attach('scrolled', { body: await window.screenshot(), contentType: 'image/png' });
  expect(errors).toEqual([]);
});

test('should run TypeScript and show a typed value', async () => {
  launched = await launchApp();
  const { window, errors } = launched;
  await typeIntoEditor(window, 'const n: number = 1');
  await window.keyboard.press('Enter');
  await window.keyboard.type('n');
  await expect(outputLine(window, 2)).toHaveText('1');
  expect(errors).toEqual([]);
});
