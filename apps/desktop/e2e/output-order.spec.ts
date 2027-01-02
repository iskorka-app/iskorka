import { expect, test } from '@playwright/test';
import type { ElectronApplication, Page } from '@playwright/test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { clickMenuItem, launchApp, openSettings } from './app.ts';
import type { LaunchedApp } from './app.ts';

// The order of the output is a tab's own: the button in the title bar and
// View → Chronological Output change the shown tab, the setting only the tabs
// that have no order of their own.

let launched: LaunchedApp | undefined;
let profile: string | undefined;

test.afterEach(async () => {
  await launched?.close();
  launched = undefined;
  if (profile) rmSync(profile, { recursive: true, force: true });
  profile = undefined;
});

// Two entries that appear in the other order than their lines; the stamp tells one run from the next.
const codeOf = (name: string): string => `const timer = setTimeout(() => console.log('${name} late'), 50)\nconsole.log('${name} early', performance.timeOrigin + performance.now())`;

interface SeededDraft {
  id: string;
  code: string;
  environment?: string;
}

async function launchWith(drafts: SeededDraft[], settings: Record<string, unknown> = {}): Promise<LaunchedApp> {
  profile = mkdtempSync(path.join(os.tmpdir(), 'iskorka-e2e-order-'));
  writeFileSync(path.join(profile, 'drafts.json'), JSON.stringify({ open: drafts, activeId: drafts[0]?.id, closed: [] }));
  writeFileSync(path.join(profile, 'settings.json'), JSON.stringify(settings));
  launched = await launchApp({ userDataDirectory: profile });
  return launched;
}

async function relaunch(): Promise<LaunchedApp> {
  await launched?.close();
  launched = await launchApp({ userDataDirectory: profile as string });
  return launched;
}

const TWO_TABS: SeededDraft[] = [
  { id: 'first', code: codeOf('first') },
  { id: 'second', code: codeOf('second') },
];

const toggle = (window: Page) => window.getByTestId('output-order-toggle');
const chronologicalRows = (window: Page) => window.getByTestId('chronological-entry');
const showTab = (window: Page, index: number) => window.getByTestId('draft-tab').nth(index).getByTestId('draft-title').click();

async function expectChronological(window: Page, name: string): Promise<void> {
  await expect(toggle(window)).toHaveAttribute('aria-pressed', 'true');
  await expect(chronologicalRows(window)).toHaveText([new RegExp(`${name} early`), new RegExp(`${name} late`)]);
}

async function expectByLine(window: Page, name: string): Promise<void> {
  await expect(toggle(window)).toHaveAttribute('aria-pressed', 'false');
  await expect(window.locator('[data-testid="output-line"][data-line="1"]')).toContainText(`${name} late`);
  await expect(chronologicalRows(window)).toHaveCount(0);
}

async function setDefaultOrder({ app, window }: LaunchedApp, order: 'by-line' | 'chronological'): Promise<void> {
  await openSettings(app, window, 'general');
  await window.getByTestId(`output-order-${order}`).check();
  await window.keyboard.press('Escape');
  await expect(window.getByTestId('settings')).toBeHidden();
}

function menuItem(app: ElectronApplication): Promise<{ checked: boolean; enabled: boolean } | null> {
  return app.evaluate(({ Menu }) => {
    const item = Menu.getApplicationMenu()?.getMenuItemById('toggle-output-order');
    return item ? { checked: item.checked, enabled: item.enabled } : null;
  });
}

test('should change the order in the shown tab only, without running its code again', async ({}, testInfo) => {
  const { window, errors } = await launchWith(TWO_TABS);
  await expectByLine(window, 'first');
  const before = await window.locator('[data-testid="output-line"][data-line="2"]').innerText();

  await toggle(window).click();
  await expectChronological(window, 'first');
  expect(await chronologicalRows(window).first().innerText()).toContain(before.trim());
  await testInfo.attach('first tab chronological', { body: await window.screenshot(), contentType: 'image/png' });

  await showTab(window, 1);
  await expectByLine(window, 'second');
  await showTab(window, 0);
  await expectChronological(window, 'first');
  expect(errors).toEqual([]);
});

test('should keep the order of a tab across a restart and when a closed tab is reopened', async () => {
  const first = await launchWith(TWO_TABS);
  await expectByLine(first.window, 'first');
  await toggle(first.window).click();
  await expectChronological(first.window, 'first');

  const { app, window, errors } = await relaunch();
  await expectChronological(window, 'first');
  await window.locator('[data-testid="draft-tab"][data-active="true"]').getByTestId('close-draft').click();
  await expectByLine(window, 'second');
  await clickMenuItem(app, 'reopen-draft');
  await expectChronological(window, 'first');
  expect(errors).toEqual([]);
});

test('should move only the tabs without an order of their own when the setting changes', async () => {
  const launchedApp = await launchWith(TWO_TABS);
  const { window, errors } = launchedApp;
  await toggle(window).click();
  await expectChronological(window, 'first');

  await setDefaultOrder(launchedApp, 'chronological');
  await showTab(window, 1);
  await expectChronological(window, 'second');
  await window.getByTestId('new-draft').click();
  await expect(toggle(window)).toHaveAttribute('aria-pressed', 'true');

  await setDefaultOrder(launchedApp, 'by-line');
  await expect(toggle(window)).toHaveAttribute('aria-pressed', 'false');
  await showTab(window, 1);
  await expectByLine(window, 'second');
  await showTab(window, 0);
  await expectChronological(window, 'first');

  // Toggled back to the setting, the tab follows it again.
  await toggle(window).click();
  await expectByLine(window, 'first');
  await setDefaultOrder(launchedApp, 'chronological');
  await expectChronological(window, 'first');
  expect(errors).toEqual([]);
});

test('should leave the editor its focus and the window its place when the button is pressed', async () => {
  const { window } = await launchWith([{ id: 'only', code: '1 + 2' }]);
  await window.getByTestId('code-editor').locator('.view-lines').click();
  await window.keyboard.press('ControlOrMeta+End');
  await toggle(window).click();
  await window.keyboard.type(' + 4');
  await expect(chronologicalRows(window)).toHaveText(['17']);
  expect(await toggle(window).evaluate((element) => getComputedStyle(element).getPropertyValue('-webkit-app-region'))).toBe('no-drag');
});

test('should have no button and no menu item to press when the values are only in the editor', async () => {
  // A Browser tab keeps its pane for the page, but there is no output in it to order.
  const { app, window, errors } = await launchWith([{ id: 'page', code: '1 + 2', environment: 'browser' }], { outputMode: 'inline' });
  await expect(window.getByTestId('web-view-pane')).toBeVisible();
  await expect(toggle(window)).toHaveCount(0);
  await expect.poll(() => menuItem(app)).toEqual({ checked: false, enabled: false });

  await openSettings(app, window, 'general');
  await window.getByTestId('output-mode-both').check();
  await expect(toggle(window)).toBeVisible();
  await expect.poll(() => menuItem(app)).toEqual({ checked: false, enabled: true });
  expect(errors).toEqual([]);
});

test('should do nothing on its shortcut when the values are only in the editor', async () => {
  const { app, window, errors } = await launchWith([{ id: 'only', code: '1 + 2' }], { outputMode: 'inline', keybindings: { 'toggle-output-order': 'Alt+O' } });
  await window.getByTestId('code-editor').locator('.view-lines').click();
  await window.keyboard.press('Alt+O');
  await openSettings(app, window, 'general');
  await window.getByTestId('output-mode-both').check();
  await window.keyboard.press('Escape');
  await expect(toggle(window)).toHaveAttribute('aria-pressed', 'false');
  // The same press with a pane to order, so the one above did reach the command.
  await window.getByTestId('code-editor').locator('.view-lines').click();
  await window.keyboard.press('Alt+O');
  await expect(toggle(window)).toHaveAttribute('aria-pressed', 'true');
  expect(errors).toEqual([]);
});

test('should tick View → Chronological Output for the shown tab and toggle it from there', async () => {
  const launchedApp = await launchWith(TWO_TABS);
  const { app, window, errors } = launchedApp;
  await expect.poll(() => menuItem(app)).toEqual({ checked: false, enabled: true });

  await clickMenuItem(app, 'toggle-output-order');
  await expectChronological(window, 'first');
  await expect.poll(() => menuItem(app)).toEqual({ checked: true, enabled: true });

  await showTab(window, 1);
  await expect.poll(() => menuItem(app)).toEqual({ checked: false, enabled: true });
  await setDefaultOrder(launchedApp, 'chronological');
  await expect.poll(() => menuItem(app)).toEqual({ checked: true, enabled: true });
  await toggle(window).click();
  await expect.poll(() => menuItem(app)).toEqual({ checked: false, enabled: true });
  expect(errors).toEqual([]);
});

test('should run from the editor with the shortcut the user gave it, and have none before', async () => {
  const { app, window, errors } = await launchWith(TWO_TABS);
  await openSettings(app, window, 'keys');
  const shortcut = window.getByTestId('shortcut-toggle-output-order');
  const accelerator = () => app.evaluate(({ Menu }) => Menu.getApplicationMenu()?.getMenuItemById('toggle-output-order')?.accelerator ?? null);
  expect(await accelerator()).toBeNull();
  await shortcut.click();
  await expect(shortcut).toHaveText('Press keys…');
  await window.keyboard.press('Alt+O');
  await expect.poll(accelerator).toBe('Alt+O');
  await window.keyboard.press('Escape');

  await window.getByTestId('code-editor').locator('.view-lines').click();
  await window.keyboard.press('Alt+O');
  await expectChronological(window, 'first');
  await window.keyboard.press('Alt+O');
  await expectByLine(window, 'first');
  expect(errors).toEqual([]);
});
