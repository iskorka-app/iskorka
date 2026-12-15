import { expect, test } from '@playwright/test';
import type { ElectronApplication, Page } from '@playwright/test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { clickMenuItem, launchApp, openSettings } from './app.ts';
import type { LaunchedApp } from './app.ts';

let launched: LaunchedApp | undefined;
let profile: string | undefined;

test.afterEach(async () => {
  await launched?.close();
  launched = undefined;
  if (profile) rmSync(profile, { recursive: true, force: true });
  profile = undefined;
});

/** Starts the app with these settings already saved, as after an earlier session. */
async function launchWithSettings(settings: Record<string, unknown>): Promise<LaunchedApp> {
  profile = mkdtempSync(path.join(os.tmpdir(), 'iskorka-e2e-wrap-'));
  writeFileSync(path.join(profile, 'settings.json'), JSON.stringify(settings));
  launched = await launchApp({ userDataDirectory: profile });
  return launched;
}

const LONG_LINE = `const words = '${'word '.repeat(60)}'`;

async function typeLongLine(window: Page): Promise<void> {
  await window.getByTestId('code-editor').locator('.view-lines').click();
  await window.keyboard.type(LONG_LINE);
}

/** Rows the editor draws for its code: one per line, more when a line wraps. */
const editorRows = (window: Page) => window.getByTestId('code-editor').locator('.view-lines .view-line');

function menuItemChecked(app: ElectronApplication): Promise<boolean | null> {
  return app.evaluate(({ Menu }) => Menu.getApplicationMenu()?.getMenuItemById('toggle-word-wrap')?.checked ?? null);
}

test('should wrap a long line of code by default, also for a profile saved before wrapping existed', async () => {
  const { app, window } = await launchWithSettings({ outputMode: 'panel' });
  await typeLongLine(window);
  await expect(editorRows(window)).not.toHaveCount(1);
  expect(await menuItemChecked(app)).toBe(true);
});

test('should turn wrapping off and on from View → Word Wrap, and the settings follow', async () => {
  launched = await launchApp();
  const { app, window } = launched;
  await typeLongLine(window);
  await expect(editorRows(window)).not.toHaveCount(1);

  await clickMenuItem(app, 'toggle-word-wrap');
  await expect(editorRows(window)).toHaveCount(1);
  expect(await menuItemChecked(app)).toBe(false);
  await openSettings(app, window, 'appearance');
  await expect(window.getByTestId('word-wrap')).not.toBeChecked();

  await window.getByTestId('word-wrap').check();
  await window.keyboard.press('Escape');
  await expect(editorRows(window)).not.toHaveCount(1);
  await expect.poll(() => menuItemChecked(app)).toBe(true);
  expect(launched.errors).toEqual([]);
});

test('should toggle wrapping with Alt+Z in the editor without typing into the code', async () => {
  launched = await launchApp();
  const { window } = launched;
  await typeLongLine(window);
  await expect(editorRows(window)).not.toHaveCount(1);

  await window.keyboard.press('Alt+KeyZ');
  await expect(editorRows(window)).toHaveCount(1);
  await window.keyboard.press('Alt+KeyZ');
  await expect(editorRows(window)).not.toHaveCount(1);
  await expect(window.getByTestId('code-editor').locator('.view-lines')).toHaveText(LONG_LINE.replaceAll(' ', ' '));
});
