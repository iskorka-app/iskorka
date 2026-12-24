import { expect, test } from '@playwright/test';
import type { ElectronApplication, Page } from '@playwright/test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { displayChord } from '../src/shared/keybindings.ts';
import { clickMenuItem, launchApp, openSettings } from './app.ts';
import type { LaunchOptions, LaunchedApp } from './app.ts';

// Switching drafts by keys: in the editor the editor runs the commands,
// everywhere else the application menu does.

const isMac = process.platform === 'darwin';
const SECOND_NEXT = isMac ? 'Meta+Shift+]' : 'Control+PageDown';
const SECOND_PREVIOUS = isMac ? 'Meta+Shift+[' : 'Control+PageUp';
const TAB_COUNT = 10;

let launched: LaunchedApp | undefined;
let profile: string | undefined;

test.afterEach(async () => {
  await launched?.close();
  launched = undefined;
  if (profile) rmSync(profile, { recursive: true, force: true });
  profile = undefined;
});

interface SeedDraft {
  title: string;
  code?: string;
  environment?: 'browser';
}

/** Launches with these drafts open and the first one shown. */
async function launchWith(drafts: readonly SeedDraft[], options: LaunchOptions = {}): Promise<LaunchedApp> {
  profile = mkdtempSync(path.join(os.tmpdir(), 'iskorka-e2e-switch-'));
  const open = drafts.map((draft, index) => ({ id: `draft-${index}`, code: '', ...draft }));
  writeFileSync(path.join(profile, 'drafts.json'), JSON.stringify({ open, activeId: 'draft-0', closed: [] }));
  launched = await launchApp({ ...options, userDataDirectory: profile });
  await expect(launched.window.getByTestId('draft-tab')).toHaveCount(drafts.length);
  return launched;
}

const numbered = (count: number): SeedDraft[] => Array.from({ length: count }, (_, index) => ({ title: `tab ${index + 1}` }));
const editorLines = (window: Page) => window.getByTestId('code-editor').locator('.view-lines');

async function expectShown(window: Page, title: string): Promise<void> {
  await expect(window.locator('[data-testid="draft-tab"][data-active="true"]').getByTestId('draft-title')).toHaveText(title);
}

/** A key press that reaches the menu when the page does not handle it, unlike Playwright's own. */
async function pressPastThePage(app: ElectronApplication, keyCode: string, modifiers: Array<'control' | 'shift'>): Promise<void> {
  await app.evaluate(
    ({ BrowserWindow }, input) => {
      const contents = BrowserWindow.getAllWindows()[0]?.webContents;
      contents?.sendInputEvent({ type: 'keyDown', ...input });
      contents?.sendInputEvent({ type: 'keyUp', ...input });
    },
    { keyCode, modifiers },
  );
}

test('should switch drafts from the editor, around the ends and by number', async ({}, testInfo) => {
  const { window, errors } = await launchWith(numbered(TAB_COUNT));
  await editorLines(window).click();
  const press = async (keys: string, title: string): Promise<void> => {
    await window.keyboard.press(keys);
    await expectShown(window, title);
  };
  await press('Control+Tab', 'tab 2');
  await press('Control+Shift+Tab', 'tab 1');
  await press('Control+Shift+Tab', 'tab 10');
  await press('Control+Tab', 'tab 1');
  await press(SECOND_NEXT, 'tab 2');
  await press(SECOND_PREVIOUS, 'tab 1');
  await press('ControlOrMeta+8', 'tab 8');
  await press('ControlOrMeta+9', 'tab 10');
  await testInfo.attach('last draft', { body: await window.screenshot(), contentType: 'image/png' });
  // The keyboard stays in the editor, of the draft shown now.
  await window.keyboard.type('1 + 2');
  await expect(window.locator('[data-testid="output-line"][data-line="1"]')).toHaveText('3');
  await press('ControlOrMeta+1', 'tab 1');
  await expect(editorLines(window)).not.toContainText('1 + 2');
  expect(errors).toEqual([]);
});

test('should stay on the shown draft when there is none with that number', async () => {
  const { window } = await launchWith(numbered(2));
  await editorLines(window).click();
  await window.keyboard.press('ControlOrMeta+5');
  await window.keyboard.type('x');
  await expectShown(window, 'tab 1');
});

test('should have the commands in the menu, with their shortcuts', async () => {
  const { app, window } = await launchWith(numbered(3));
  const accelerators = await app.evaluate(
    ({ Menu }, ids) => ids.map((id) => Menu.getApplicationMenu()?.getMenuItemById(id)?.accelerator),
    ['next-draft', 'next-draft-second-chord', 'go-to-draft-1', 'go-to-last-draft'],
  );
  expect(accelerators).toEqual(isMac ? ['Ctrl+Tab', 'CmdOrCtrl+Shift+]', 'CmdOrCtrl+1', 'CmdOrCtrl+9'] : ['CmdOrCtrl+Tab', 'CmdOrCtrl+PageDown', 'CmdOrCtrl+1', 'CmdOrCtrl+9']);
  await clickMenuItem(app, 'next-draft');
  await expectShown(window, 'tab 2');
  await clickMenuItem(app, 'go-to-last-draft');
  await expectShown(window, 'tab 3');
  await clickMenuItem(app, 'previous-draft');
  await expectShown(window, 'tab 2');
});

test('should switch drafts by keys with the focus outside the editor', async () => {
  test.skip(isMac, 'the macOS menu takes only key presses that come from the system');
  const { app, window } = await launchWith(numbered(3));
  const leaveEditor = () => window.getByTestId('new-draft').focus();
  await leaveEditor();
  await pressPastThePage(app, 'Tab', ['control']);
  await expectShown(window, 'tab 2');
  await leaveEditor();
  await pressPastThePage(app, 'PageDown', ['control']);
  await expectShown(window, 'tab 3');
  await leaveEditor();
  await pressPastThePage(app, 'Tab', ['control', 'shift']);
  await expectShown(window, 'tab 2');
  await leaveEditor();
  await pressPastThePage(app, '1', ['control']);
  await expectShown(window, 'tab 1');
});

test('should give the second shortcut to another command and keep the first', async () => {
  const { app, window } = await launchWith(numbered(2));
  await openSettings(app, window, 'keys');
  const second = displayChord(isMac ? 'CmdOrCtrl+Shift+]' : 'CmdOrCtrl+PageDown', process.platform);
  await expect(window.getByTestId('shortcut-second-next-draft')).toHaveText(`also ${second}`);
  await window.getByTestId('shortcut-run').click();
  await window.keyboard.press(SECOND_NEXT);
  await expect(window.getByTestId('shortcut-taken')).toContainText(`${second} is the shortcut of Next Draft.`);
  await window.getByTestId('shortcut-take').click();
  await expect(window.getByTestId('shortcut-run')).toHaveText(second);
  await expect(window.getByTestId('shortcut-second-next-draft')).toHaveCount(0);
  await expect(window.getByTestId('shortcut-next-draft')).toHaveText(displayChord(isMac ? 'Ctrl+Tab' : 'CmdOrCtrl+Tab', process.platform));
});

// Focus is real only in a shown, focused window: CI's virtual display, or a
// local run that asks for it (it takes the user's focus).
test('should bring the keyboard back to the editor from the page of a Browser draft', async () => {
  test.skip(!process.env.CI && process.env.ISKORKA_REAL_MOUSE !== '1', 'needs a window with real focus: CI, or ISKORKA_REAL_MOUSE=1');
  const { app, window } = await launchWith([{ title: 'page', code: "document.body.append('hello')", environment: 'browser' }, { title: 'plain' }], { realWindow: true });
  const focus = () =>
    app.evaluate(({ BrowserWindow, webContents }) => {
      const shown = BrowserWindow.getAllWindows()[0];
      return {
        editor: shown?.webContents.isFocused() ?? false,
        page: webContents.getAllWebContents().some((contents) => contents !== shown?.webContents && contents.isFocused()),
      };
    });
  await expect.poll(() => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.contentView.children.length ?? 0)).toBeGreaterThan(0);
  await app.evaluate(({ app: electronApp, BrowserWindow, webContents }) => {
    electronApp.focus({ steal: true });
    const shown = BrowserWindow.getAllWindows()[0];
    shown?.focus();
    webContents
      .getAllWebContents()
      .find((contents) => contents !== shown?.webContents)
      ?.focus();
  });
  await expect.poll(focus).toEqual({ editor: false, page: true });
  await clickMenuItem(app, 'next-draft');
  await expectShown(window, 'plain');
  await expect.poll(focus).toEqual({ editor: true, page: false });
  expect(await window.evaluate(() => document.activeElement?.closest('[data-testid="code-editor"]') !== null)).toBe(true);
});
