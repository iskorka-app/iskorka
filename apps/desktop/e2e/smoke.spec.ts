import { expect, test } from '@playwright/test';

import { launchApp } from './app.ts';
import type { LaunchedApp } from './app.ts';

let launched: LaunchedApp | undefined;

test.afterEach(async () => {
  await launched?.close();
  launched = undefined;
});

test('should open a window where the editor accepts typing and checks types', async ({}, testInfo) => {
  launched = await launchApp();
  const { window, errors } = launched;
  const editor = window.getByTestId('code-editor');
  await expect(editor.locator('.monaco-editor')).toBeVisible();
  await testInfo.attach('before', { body: await window.screenshot(), contentType: 'image/png' });

  await editor.locator('.view-lines').click();
  await window.keyboard.type('const answer: number = 42');
  await window.keyboard.press('Enter');
  await window.keyboard.type('const wrong: string = 1');

  await expect(editor.locator('.view-lines')).toContainText('const answer: number = 42');
  // A squiggle under the wrong type proves the TypeScript worker runs in the built app.
  // While the keys come in, a check of half-typed code can underline more for a moment.
  await expect(editor.locator('.squiggly-error')).toHaveCount(1);
  await expect(editor.locator('.squiggly-error')).toBeVisible();
  await testInfo.attach('after', { body: await window.screenshot(), contentType: 'image/png' });

  // The versions moved from the status bar to the settings window.
  await window.getByTestId('activity-settings').click();
  await expect(window.getByTestId('app-versions')).toHaveText(/^Electron 45\.\d+\.\d+ · Node \d+/);

  expect(errors).toEqual([]);
});
