import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { launchApp } from './app.ts';
import type { LaunchedApp } from './app.ts';

let launched: LaunchedApp | undefined;
let profile: string | undefined;

test.afterEach(async () => {
  await launched?.close();
  launched = undefined;
  if (profile) rmSync(profile, { recursive: true, force: true });
  profile = undefined;
});

const DRAG_PX = 200;
const DEFAULT_SHARE = 0.4;
const MANY_TABS = 15;

const widthOf = async (window: Page, testId: string): Promise<number> => (await window.getByTestId(testId).boundingBox())?.width ?? 0;
const panesWidth = async (window: Page): Promise<number> => (await window.locator('.panes').boundingBox())?.width ?? 0;

function storedShare(directory: string): number | undefined {
  const file = path.join(directory, 'settings.json');
  return existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as { outputShare?: number }).outputShare : undefined;
}

test('should resize the output with the splitter, keep the width and reset it on double-click', async () => {
  profile = mkdtempSync(path.join(os.tmpdir(), 'iskorka-e2e-window-'));
  launched = await launchApp({ userDataDirectory: profile });
  const { window } = launched;
  const before = await widthOf(window, 'output-pane');
  const splitter = await window.getByTestId('pane-splitter').boundingBox();
  if (!splitter) throw new Error('no splitter');

  await window.mouse.move(splitter.x + splitter.width / 2, splitter.y + 100);
  await window.mouse.down();
  await window.mouse.move(splitter.x - DRAG_PX, splitter.y + 100, { steps: 10 });
  await window.mouse.up();
  await expect.poll(() => widthOf(window, 'output-pane')).toBeGreaterThan(before + DRAG_PX - 10);
  await expect.poll(() => storedShare(profile as string)).toBeGreaterThan(DEFAULT_SHARE);
  const dragged = await widthOf(window, 'output-pane');
  expect(launched.errors).toEqual([]);
  await launched.close();

  launched = await launchApp({ userDataDirectory: profile });
  const restarted = launched.window;
  await expect.poll(async () => Math.abs((await widthOf(restarted, 'output-pane')) - dragged)).toBeLessThan(2);

  await restarted.getByTestId('pane-splitter').dblclick();
  const expected = (await panesWidth(restarted)) * DEFAULT_SHARE;
  await expect.poll(async () => Math.abs((await widthOf(restarted, 'output-pane')) - expected)).toBeLessThan(2);
});

test('should move the window by the tab bar but not by the tabs', async () => {
  launched = await launchApp();
  const { app, window } = launched;
  const region = (selector: string) =>
    window.locator(selector).first().evaluate((element) => getComputedStyle(element).getPropertyValue('-webkit-app-region'));
  expect(await region('.tab-bar')).toBe('drag');
  expect(await region('[data-testid="draft-tab"]')).toBe('no-drag');
  expect(await region('[data-testid="new-draft"]')).toBe('no-drag');
  expect(await region('[data-testid="environment-picker"]')).toBe('no-drag');
  if (process.platform === 'darwin') {
    // The traffic lights sit inside the tab bar, left of the first tab.
    const lights = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.getWindowButtonPosition());
    expect(lights).toEqual({ x: 14, y: 12 });
  }
});

test('should show no scrollbar in the tab bar, with one tab or many', async () => {
  launched = await launchApp();
  const { window } = launched;
  // What a scrollbar takes from the bar's width and height, and what the bar hides below its edge.
  const sizes = () =>
    window.getByRole('tablist', { name: 'Drafts' }).evaluate((bar: HTMLElement) => ({
      vertical: bar.offsetWidth - bar.clientWidth,
      horizontal: bar.offsetHeight - bar.clientHeight,
      hidden: bar.scrollHeight - bar.clientHeight,
    }));
  const attach = async (name: string): Promise<void> =>
    test.info().attach(name, { body: await window.locator('.title-bar').screenshot(), contentType: 'image/png' });

  await attach('one tab');
  expect.soft(await sizes()).toEqual({ vertical: 0, horizontal: 0, hidden: 0 });

  for (let count = 1; count < MANY_TABS; count++) await window.getByTestId('new-draft').click();
  await expect(window.getByTestId('draft-tab')).toHaveCount(MANY_TABS);
  await attach('many tabs');
  expect.soft(await sizes()).toEqual({ vertical: 0, horizontal: 0, hidden: 0 });
});
