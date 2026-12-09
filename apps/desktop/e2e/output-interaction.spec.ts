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

type CopyProbe = typeof globalThis & { copiedText?: string };

test('should list entries in the order they appeared, each with its line', async ({}, testInfo) => {
  launched = await launchApp();
  const { window, errors } = launched;
  await typeLines(window, ["const timer = setTimeout(() => console.log('late'), 50)", "'early'"]);
  await expect(outputLine(window, 1)).toHaveText('late');

  const orderToggle = window.getByTestId('output-order-toggle');
  await orderToggle.click();
  await expect(orderToggle).toHaveAttribute('aria-pressed', 'true');
  const rows = window.getByTestId('chronological-entry');
  await expect(rows).toHaveText(['2early', '1late']);
  await testInfo.attach('chronological', { body: await window.screenshot(), contentType: 'image/png' });

  await orderToggle.click();
  await expect(orderToggle).toHaveAttribute('aria-pressed', 'false');
  await expect(outputLine(window, 2)).toHaveText('early');
  expect(errors).toEqual([]);
});

test('should open the error in the inspector from the chronological list', async () => {
  launched = await launchApp();
  const { window, errors } = launched;
  await typeLines(window, ["'before'", "throw new TypeError('nope')"]);
  await expect(outputLine(window, 2).getByTestId('line-error')).toHaveText('TypeError: nope');

  await window.getByTestId('output-order-toggle').click();
  await window.getByTestId('chronological-entry').filter({ hasText: 'TypeError: nope' }).locator('.entry-error').click();
  await expect(window.getByTestId('inspected-error')).toContainText('TypeError: nope');
  expect(errors).toEqual([]);
});

test('should highlight the line of a hovered entry and put the cursor there on click', async () => {
  launched = await launchApp();
  const { window, errors } = launched;
  await typeLines(window, ['1 + 2', '3 + 4']);
  await expect(outputLine(window, 2)).toHaveText('7');

  await outputLine(window, 1).hover();
  await expect(window.getByTestId('code-editor').locator('.output-hover-line')).toHaveCount(1);
  // The cursor is on line 2 after typing; the click moves it to the end of line 1.
  await outputLine(window, 1).click();
  await window.keyboard.type(' + 10');
  await expect(outputLine(window, 1)).toHaveText('13');
  expect(errors).toEqual([]);
});

test('should copy the text of an entry from its context menu', async () => {
  launched = await launchApp();
  const { app, window, errors } = launched;
  // A test must never touch the user's real clipboard.
  await app.evaluate(({ clipboard }) => {
    clipboard.writeText = async (text: string) => {
      (globalThis as CopyProbe).copiedText = text;
    };
  });
  await typeLines(window, ["({ a: 1, b: 'x' })"]);
  await expect(outputLine(window, 1)).toHaveText("{ a: 1, b: 'x' }");

  await outputLine(window, 1).getByTestId('entry').click({ button: 'right' });
  await window.getByTestId('entry-menu-copy').click();
  await expect.poll(() => app.evaluate(() => (globalThis as CopyProbe).copiedText)).toBe("{ a: 1, b: 'x' }");
  await expect(window.getByTestId('entry-menu')).toHaveCount(0);
  expect(errors).toEqual([]);
});
