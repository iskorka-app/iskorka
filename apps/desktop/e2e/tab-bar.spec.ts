import { expect, test } from '@playwright/test';
import type { Locator, Page } from '@playwright/test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { launchApp } from './app.ts';
import type { LaunchedApp } from './app.ts';

// More tabs than fit: they keep a readable width, the strip scrolls, and the
// shown tab is always in sight.

const MANY_TABS = 15;
const LONG_TAB = 3;
const WINDOW_WIDTH = 1024;
const NARROW_WINDOW_WIDTH = 800;
const WINDOW_HEIGHT = 700;
const MIN_LONG_TAB_WIDTH = 150;
const LONG_TITLE = 'a title that takes more than its tab';
const WHEEL_STEP = 120;

let launched: LaunchedApp | undefined;
let profile: string | undefined;

test.afterEach(async () => {
  await launched?.close();
  launched = undefined;
  if (profile) rmSync(profile, { recursive: true, force: true });
  profile = undefined;
});

const tabs = (window: Page): Locator => window.getByTestId('draft-tab');
const strip = (window: Page): Locator => window.getByRole('tablist', { name: 'Drafts' });
const scrollLeft = (window: Page): Promise<number> => strip(window).evaluate((element) => element.scrollLeft);

async function resizeWindow({ app }: LaunchedApp, width: number): Promise<void> {
  await app.evaluate(({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0]?.setContentSize(w, h), [width, WINDOW_HEIGHT] as const);
}

/** Launches with `MANY_TABS` drafts, all but one untitled, the one at `active` shown, in a window they do not fit. */
async function launchWithManyTabs(active: number): Promise<LaunchedApp> {
  profile = mkdtempSync(path.join(os.tmpdir(), 'iskorka-e2e-tab-bar-'));
  const open = Array.from({ length: MANY_TABS }, (_, index) => ({ id: `draft-${index}`, code: '', ...(index === LONG_TAB ? { title: LONG_TITLE } : {}) }));
  writeFileSync(path.join(profile, 'drafts.json'), JSON.stringify({ open, activeId: `draft-${active}`, closed: [] }));
  launched = await launchApp({ userDataDirectory: profile });
  await expect(tabs(launched.window)).toHaveCount(MANY_TABS);
  await resizeWindow(launched, WINDOW_WIDTH);
  await expect.poll(() => launched?.window.evaluate(() => innerWidth)).toBe(WINDOW_WIDTH);
  return launched;
}

/** Whether the whole shown tab is inside the strip's visible part. */
const activeTabInSight = (window: Page): Promise<boolean> =>
  strip(window).evaluate((element) => {
    const visible = element.getBoundingClientRect();
    const tab = element.querySelector('[data-active="true"]')?.getBoundingClientRect();
    return tab !== undefined && tab.left >= visible.left - 1 && tab.right <= visible.right + 1;
  });

test('should keep tabs readable and scroll them when they do not fit', async ({}, testInfo) => {
  const { window, errors } = await launchWithManyTabs(0);
  await testInfo.attach('many tabs', { body: await window.locator('.title-bar').screenshot(), contentType: 'image/png' });
  const cutTitles = await window.getByTestId('draft-title').evaluateAll((titles) => titles.filter((title) => title.scrollWidth > title.clientWidth).map((title) => title.textContent));
  expect(cutTitles).toEqual([LONG_TITLE]);
  expect((await tabs(window).nth(LONG_TAB).boundingBox())?.width).toBeCloseTo(MIN_LONG_TAB_WIDTH, 0);
  expect(await strip(window).evaluate((element) => element.scrollWidth - element.clientWidth)).toBeGreaterThan(0);
  expect(errors).toEqual([]);
});

test('should keep the shown tab in sight at launch, after a switch and in a narrower window', async ({}, testInfo) => {
  const launchedApp = await launchWithManyTabs(MANY_TABS - 1);
  const { window } = launchedApp;
  await expect.poll(() => activeTabInSight(window)).toBe(true);
  expect(await scrollLeft(window)).toBeGreaterThan(0);
  await testInfo.attach('last tab shown', { body: await window.locator('.title-bar').screenshot(), contentType: 'image/png' });

  await resizeWindow(launchedApp, NARROW_WINDOW_WIDTH);
  await expect.poll(() => window.evaluate(() => innerWidth)).toBe(NARROW_WINDOW_WIDTH);
  await expect.poll(() => activeTabInSight(window)).toBe(true);

  await strip(window).evaluate((element) => element.scrollTo({ left: 0 }));
  await tabs(window).first().getByTestId('draft-title').click();
  await expect.poll(() => activeTabInSight(window)).toBe(true);
  await window.getByTestId('new-draft').click();
  await expect(tabs(window)).toHaveCount(MANY_TABS + 1);
  await expect(tabs(window).last()).toHaveAttribute('data-active', 'true');
  await expect.poll(() => activeTabInSight(window)).toBe(true);

  // A draft is named by its first line, so its tab grows while the user types.
  await window.getByTestId('code-editor').locator('.view-lines').click();
  await window.keyboard.type('// a first line that is longer');
  await expect(tabs(window).last().getByTestId('draft-title')).toContainText('a first line');
  await expect.poll(() => activeTabInSight(window)).toBe(true);
});

test('should scroll the tabs with a plain mouse wheel', async () => {
  const { window } = await launchWithManyTabs(0);
  await tabs(window).nth(2).hover();
  await window.mouse.wheel(0, WHEEL_STEP);
  await expect.poll(() => scrollLeft(window)).toBe(WHEEL_STEP);
  await window.mouse.wheel(0, -WHEEL_STEP);
  await expect.poll(() => scrollLeft(window)).toBe(0);
});

test('should keep the new tab button in sight, beside the tabs and not over them', async () => {
  const { window } = await launchWithManyTabs(0);
  const button = await window.getByTestId('new-draft').boundingBox();
  const visible = await strip(window).boundingBox();
  const order = await window.getByTestId('output-order-toggle').boundingBox();
  const picker = await window.getByTestId('environment-picker').boundingBox();
  if (!button || !visible || !order || !picker) throw new Error('the title bar is not drawn');
  expect(button.x).toBeGreaterThanOrEqual(visible.x + visible.width);
  expect(button.x + button.width).toBeLessThan(order.x);
  expect(order.x + order.width).toBeLessThanOrEqual(picker.x);
});
