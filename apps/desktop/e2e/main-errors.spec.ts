import { expect, test } from '@playwright/test';

import { launchApp } from './app.ts';
import type { LaunchedApp } from './app.ts';

let launched: LaunchedApp | undefined;

test.afterEach(async () => {
  await launched?.close();
  launched = undefined;
});

// An uncaught exception of main showed Electron's native dialog on top of the
// user's desktop during a test run, invisible window or not. Under test it
// goes to stderr and fails the test through `errors`.
test('should report an uncaught exception of main as a test error, not a dialog', async () => {
  launched = await launchApp();
  const { app, errors } = launched;
  await app.evaluate(({ dialog }) => {
    const shown: string[] = [];
    (globalThis as { shownErrorBoxes?: string[] }).shownErrorBoxes = shown;
    dialog.showErrorBox = (title, content) => shown.push(`${title}: ${content}`);
    setTimeout(() => {
      throw new Error('thrown in main by a test');
    });
  });
  await expect.poll(() => errors.find((error) => error.includes('thrown in main by a test'))).toBeTruthy();
  expect(await app.evaluate(() => (globalThis as { shownErrorBoxes?: string[] }).shownErrorBoxes)).toEqual([]);
  // The error is expected here; other tests fail on any.
  errors.length = 0;
});
