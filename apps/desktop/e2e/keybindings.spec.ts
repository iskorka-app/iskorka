import { expect, test } from '@playwright/test';
import type { ElectronApplication, Page } from '@playwright/test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { displayChord } from '../src/shared/keybindings.ts';
import { launchApp, openSettings } from './app.ts';
import type { LaunchedApp } from './app.ts';

// Keyboard shortcuts: recorded in the settings, kept across a restart, run
// by the menu and, in the editor, by the editor itself.

let launched: LaunchedApp | undefined;
let root: string | undefined;

test.afterEach(async () => {
  await launched?.close();
  launched = undefined;
  if (root) rmSync(root, { recursive: true, force: true });
  root = undefined;
});

// Each run of the draft adds an x to runs.txt in its working folder.
const COUNTING_CODE = "import { appendFileSync } from 'node:fs'\nappendFileSync('runs.txt', 'x')";

function setup(code: string): { profile: string; folder: string } {
  root = mkdtempSync(path.join(os.tmpdir(), 'iskorka-e2e-keys-'));
  const profile = path.join(root, 'profile');
  const folder = path.join(root, 'work');
  mkdirSync(profile);
  mkdirSync(folder);
  writeFileSync(path.join(profile, 'drafts.json'), JSON.stringify({ open: [{ id: 'draft', code, workingDirectory: folder }], activeId: 'draft', closed: [] }));
  return { profile, folder };
}

const runs = (folder: string): number => (existsSync(path.join(folder, 'runs.txt')) ? readFileSync(path.join(folder, 'runs.txt'), 'utf8').length : 0);
const storedCode = (profile: string): string | undefined =>
  (JSON.parse(readFileSync(path.join(profile, 'drafts.json'), 'utf8')) as { open: Array<{ code: string }> }).open[0]?.code;
const shown = (chord: string): string => displayChord(chord, process.platform);
const editorLines = (window: Page) => window.getByTestId('code-editor').locator('.view-lines');

/** The menu item's shortcut; null when it has none. */
async function acceleratorOf(app: ElectronApplication, id: string): Promise<string | null> {
  return app.evaluate(({ Menu }, itemId) => Menu.getApplicationMenu()?.getMenuItemById(itemId)?.accelerator ?? null, id);
}

/** Clicks a command's shortcut in the settings and presses `keys`. */
async function record(window: Page, command: string, keys: string): Promise<void> {
  await window.getByTestId(`shortcut-${command}`).click();
  await expect(window.getByTestId(`shortcut-${command}`)).toHaveText('Press keys…');
  await window.keyboard.press(keys);
}

test('should rebind Run, keep it after a restart and run once with it in the editor', async ({}, testInfo) => {
  const { profile, folder } = setup(COUNTING_CODE);
  launched = await launchApp({ userDataDirectory: profile });
  const { app, window } = launched;
  await expect.poll(() => runs(folder)).toBe(1);
  await openSettings(app, window, 'keys');
  await record(window, 'run', 'ControlOrMeta+Enter');
  await expect(window.getByTestId('shortcut-run')).toHaveText(shown('CmdOrCtrl+Enter'));
  await expect(window.getByTestId('shortcut-reset-run')).toBeVisible();
  await testInfo.attach('shortcuts', { body: await window.screenshot(), contentType: 'image/png' });
  await expect.poll(() => acceleratorOf(app, 'run')).toBe('CmdOrCtrl+Enter');
  await launched.close();

  launched = await launchApp({ userDataDirectory: profile });
  const relaunched = launched;
  expect(await acceleratorOf(relaunched.app, 'run')).toBe('CmdOrCtrl+Enter');
  await expect.poll(() => runs(folder)).toBe(2);
  await editorLines(relaunched.window).click();
  // In the editor ⌘↩ would insert a line; the command takes it.
  await relaunched.window.keyboard.press('ControlOrMeta+Enter');
  await expect.poll(() => runs(folder)).toBe(3);
  await relaunched.window.waitForTimeout(500);
  expect(runs(folder)).toBe(3);
  expect(storedCode(profile)).toBe(COUNTING_CODE);
  expect(relaunched.errors).toEqual([]);
});

test('should take the menu shortcuts away while one is recorded and keep the old one on Esc', async () => {
  const { profile } = setup('1');
  launched = await launchApp({ userDataDirectory: profile });
  const { app, window } = launched;
  await openSettings(app, window, 'keys');
  await window.getByTestId('shortcut-save').click();
  await expect.poll(() => acceleratorOf(app, 'save')).toBeNull();
  expect(await acceleratorOf(app, 'run')).toBeNull();

  await window.keyboard.press('Escape');
  await expect(window.getByTestId('settings')).toBeVisible();
  await expect(window.getByTestId('shortcut-save')).toHaveText(shown('CmdOrCtrl+S'));
  await expect.poll(() => acceleratorOf(app, 'save')).toBe('CmdOrCtrl+S');
  expect(await acceleratorOf(app, 'run')).toBe('CmdOrCtrl+R');
  expect(launched.errors).toEqual([]);
});

test('should give a taken shortcut to another command only when the user takes it, and reset all', async () => {
  const { profile } = setup('1');
  launched = await launchApp({ userDataDirectory: profile });
  const { app, window } = launched;
  await openSettings(app, window, 'keys');

  await record(window, 'stop', 'ControlOrMeta+R');
  await expect(window.getByTestId('shortcut-taken')).toContainText(`${shown('CmdOrCtrl+R')} is the shortcut of Run.`);
  await window.getByTestId('shortcut-keep').click();
  await expect(window.getByTestId('shortcut-stop')).toHaveText(shown('CmdOrCtrl+Shift+R'));

  await record(window, 'stop', 'ControlOrMeta+R');
  await window.getByTestId('shortcut-take').click();
  await expect(window.getByTestId('shortcut-stop')).toHaveText(shown('CmdOrCtrl+R'));
  await expect(window.getByTestId('shortcut-run')).toHaveText('—');
  await expect.poll(() => acceleratorOf(app, 'stop')).toBe('CmdOrCtrl+R');
  expect(await acceleratorOf(app, 'run')).toBeNull();

  await window.getByTestId('shortcuts-reset-all').click();
  await expect(window.getByTestId('shortcut-run')).toHaveText(shown('CmdOrCtrl+R'));
  await expect.poll(() => acceleratorOf(app, 'run')).toBe('CmdOrCtrl+R');
  expect(await acceleratorOf(app, 'stop')).toBe('CmdOrCtrl+Shift+R');
  const saved = JSON.parse(readFileSync(path.join(profile, 'settings.json'), 'utf8')) as Record<string, unknown>;
  expect(saved.keybindings).toBeUndefined();
  expect(launched.errors).toEqual([]);
});

test('should refuse a letter alone and a fixed shortcut, and leave a command without one on Backspace', async () => {
  const { profile } = setup('1');
  launched = await launchApp({ userDataDirectory: profile });
  const { app, window } = launched;
  await openSettings(app, window, 'keys');

  await record(window, 'new-draft', 'K');
  await expect(window.getByTestId('shortcut-refused')).toContainText('would type in the editor');
  await window.keyboard.press('ControlOrMeta+C');
  await expect(window.getByTestId('shortcut-refused')).toContainText(`${shown('CmdOrCtrl+C')} is Copy`);
  await window.keyboard.press('Backspace');
  await expect(window.getByTestId('shortcut-new-draft')).toHaveText('—');
  await expect.poll(() => acceleratorOf(app, 'new-draft')).toBeNull();
  expect(launched.errors).toEqual([]);
});

test('should format with a new shortcut and no longer with Shift+Alt+F', async () => {
  const unformatted = 'const  spaced  =  1';
  const { profile } = setup(unformatted);
  launched = await launchApp({ userDataDirectory: profile });
  const { app, window } = launched;
  await openSettings(app, window, 'keys');
  await record(window, 'format-document', 'ControlOrMeta+Alt+L');
  await expect(window.getByTestId('shortcut-format-document')).toHaveText(shown('CmdOrCtrl+Alt+L'));
  await window.keyboard.press('Escape');
  await expect(window.getByTestId('settings')).toBeHidden();

  await editorLines(window).click();
  await window.keyboard.press('Shift+Alt+F');
  await window.waitForTimeout(800);
  expect(storedCode(profile)).toBe(unformatted);
  await window.keyboard.press('ControlOrMeta+Alt+L');
  // One line of code gets the platform's line break from the editor: CRLF on Windows.
  await expect.poll(() => storedCode(profile)?.replaceAll('\r\n', '\n')).toBe('const spaced = 1;\n');
  expect(launched.errors).toEqual([]);
});
