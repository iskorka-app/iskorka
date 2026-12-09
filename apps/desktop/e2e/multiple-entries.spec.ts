import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';

import { launchApp } from './app.ts';
import type { LaunchedApp } from './app.ts';

let launched: LaunchedApp | undefined;

test.afterEach(async () => {
  await launched?.close();
  launched = undefined;
});

const outputLine = (window: Page, line: number) => window.locator(`[data-testid="output-line"][data-line="${line}"]`);

async function typeIntoEditor(window: Page, text: string): Promise<void> {
  await window.getByTestId('code-editor').locator('.view-lines').click();
  await window.keyboard.type(text);
}

test('should show every value of a line that ran several times', async () => {
  launched = await launchApp();
  const { window, errors } = launched;
  await typeIntoEditor(window, '[1, 2, 3].map(x => x * 2 /*?*/)');
  await expect(outputLine(window, 1)).toContainText('2  4  6');
  await expect(outputLine(window, 1).getByTestId('more-entries')).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('should fold entries that do not fit into +N and list them all on click', async ({}, testInfo) => {
  launched = await launchApp();
  const { window, errors } = launched;
  await typeIntoEditor(window, 'for (let i = 0; i < 200; i++) i //?');

  const more = outputLine(window, 1).getByTestId('more-entries');
  await expect(more).toHaveText(/^\+\d+$/);
  const hidden = Number((await more.textContent())?.slice(1));
  expect(hidden).toBeGreaterThan(0);
  await expect(outputLine(window, 1)).toContainText('0  1  2');
  await testInfo.attach('folded', { body: await window.screenshot(), contentType: 'image/png' });

  await more.click();
  const items = window.getByTestId('line-entries-item');
  await expect(items).toHaveCount(200);
  await expect(items.first()).toHaveText('0');
  await expect(items.last()).toHaveText('199');
  await testInfo.attach('expanded', { body: await window.screenshot(), contentType: 'image/png' });

  await window.keyboard.press('Escape');
  await expect(window.getByTestId('line-entries-list')).toHaveCount(0);
  expect(errors).toEqual([]);
});
