import { expect, test } from '@playwright/test';

import { launchApp } from './app.ts';
import type { LaunchedApp } from './app.ts';

let launched: LaunchedApp | undefined;

test.afterEach(async () => {
  await launched?.close();
  launched = undefined;
});

type FlagWindow = Window & { __inlineScriptRan?: boolean };

// These play the part of hostile content in the UI page (e.g. a value that
// smuggled markup in): the baseline must hold even then.
test('should keep the UI page from navigating away or opening windows', async () => {
  launched = await launchApp();
  const { app, window: page } = launched;
  const startUrl = page.url();
  expect(startUrl).toMatch(/^app:\/\/renderer\//);

  await page.evaluate(() => {
    window.location.href = 'https://example.com/';
  });
  await page.waitForTimeout(500);
  expect(page.url()).toBe(startUrl);

  const opened = await page.evaluate(() => window.open('https://example.com/') === null);
  expect(opened).toBe(true);
  expect(app.windows()).toHaveLength(1);
});

test('should give the UI page no Node.js and enforce the content security policy', async () => {
  launched = await launchApp();
  const { window: page } = launched;
  const globals = await page.evaluate(() => ({ require: typeof (globalThis as Record<string, unknown>).require, process: typeof (globalThis as Record<string, unknown>).process }));
  expect(globals).toEqual({ require: 'undefined', process: 'undefined' });

  const inlineScriptRan = await page.evaluate(async () => {
    const script = document.createElement('script');
    script.textContent = 'window.__inlineScriptRan = true;';
    document.body.append(script);
    await new Promise((resolve) => setTimeout(resolve, 100));
    return (globalThis as unknown as FlagWindow).__inlineScriptRan === true;
  });
  expect(inlineScriptRan).toBe(false);
});
