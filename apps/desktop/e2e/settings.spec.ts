import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { launchApp, openSettings } from './app.ts';
import type { LaunchedApp } from './app.ts';

let launched: LaunchedApp | undefined;
let sharedProfile: string | undefined;

test.afterEach(async () => {
  await launched?.close();
  launched = undefined;
  if (sharedProfile) rmSync(sharedProfile, { recursive: true, force: true });
  sharedProfile = undefined;
});

const newProfile = (): string => {
  sharedProfile = mkdtempSync(path.join(os.tmpdir(), 'iskorka-e2e-settings-'));
  return sharedProfile;
};

/** Reads the saved settings; empty until the app has saved them for the first time. */
function storedSettings(profile: string): Record<string, unknown> {
  const file = path.join(profile, 'settings.json');
  return existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>) : {};
}

test('should keep changed settings after a restart', async ({}, testInfo) => {
  const profile = newProfile();
  launched = await launchApp({ userDataDirectory: profile });
  const { window } = launched;
  await openSettings(launched.app, window, 'general');
  // Opening settings must leave the drafts alone.
  await expect(window.getByTestId('draft-tab')).toHaveCount(1);
  await expect(window.getByTestId('output-mode-panel')).toBeChecked();

  await window.getByTestId('output-mode-both').check();
  await window.getByTestId('show-undefined').check();
  await window.getByTestId('settings-section-run').click();
  await expect(window.getByTestId('loop-guard-time')).toHaveValue('1000');
  await window.getByTestId('loop-guard-mode').selectOption('both');
  await window.getByTestId('loop-guard-time').fill('2500');
  await testInfo.attach('settings changed', { body: await window.screenshot(), contentType: 'image/png' });
  await expect.poll(() => storedSettings(profile).loopGuardTimeMs).toBe(2500);
  await window.keyboard.press('Escape');
  await expect(window.getByTestId('settings')).toBeHidden();
  expect(launched.errors).toEqual([]);
  await launched.close();

  launched = await launchApp({ userDataDirectory: profile });
  const restarted = launched.window;
  await openSettings(launched.app, restarted, 'general');
  await expect(restarted.getByTestId('output-mode-both')).toBeChecked();
  await expect(restarted.getByTestId('show-undefined')).toBeChecked();
  await restarted.getByTestId('settings-section-run').click();
  await expect(restarted.getByTestId('loop-guard-mode')).toHaveValue('both');
  await expect(restarted.getByTestId('loop-guard-time')).toHaveValue('2500');
  expect(launched.errors).toEqual([]);
});

test('should not save a limit outside its range', async () => {
  const profile = newProfile();
  launched = await launchApp({ userDataDirectory: profile });
  const { window } = launched;
  await openSettings(launched.app, window, 'run');
  const timeLimit = window.getByTestId('loop-guard-time');
  await timeLimit.fill('1200');
  await expect.poll(() => storedSettings(profile).loopGuardTimeMs).toBe(1200);
  await timeLimit.fill('5');
  await expect(timeLimit).toHaveAttribute('aria-invalid', 'true');
  // Another change saves the settings again; the invalid limit stays out of them.
  await window.getByTestId('settings-section-general').click();
  await window.getByTestId('show-undefined').check();
  await expect.poll(() => storedSettings(profile).showUndefined).toBe(true);
  expect(storedSettings(profile).loopGuardTimeMs).toBe(1200);
});

async function typeCode(window: Page, code: string): Promise<void> {
  await window.getByTestId('code-editor').locator('.view-lines').click();
  await window.keyboard.type(code);
}

test('should start with default settings when settings.json is broken', async () => {
  const profile = newProfile();
  writeFileSync(path.join(profile, 'settings.json'), '{ broken');
  launched = await launchApp({ userDataDirectory: profile });
  const { window } = launched;
  await typeCode(window, '1 + 2');
  await expect(window.locator('[data-testid="output-line"][data-line="1"]')).toHaveText('3');
  await openSettings(launched.app, window, 'general');
  await expect(window.getByTestId('output-mode-panel')).toBeChecked();
  await window.getByTestId('settings-section-run').click();
  await expect(window.getByTestId('loop-guard-time')).toHaveValue('1000');
  expect(readdirSync(profile).some((name) => name.startsWith('settings.json.broken-'))).toBe(true);
  expect(launched.errors).toEqual([]);
});

test('should paste into the editor after the settings close', async () => {
  launched = await launchApp();
  const { app, window, errors } = launched;
  const editor = window.getByTestId('code-editor');
  await editor.locator('.view-lines').click();
  await openSettings(app, window, 'general');
  await window.getByTestId('settings-done').click();
  await expect(window.getByTestId('settings')).toBeHidden();
  await editor.locator('.view-lines').click();

  // Where the paste goes, caught and dropped before anything reads the clipboard.
  await window.evaluate(() => {
    const record = globalThis as typeof globalThis & { pastedInEditor?: boolean };
    document.addEventListener(
      'paste',
      (event) => {
        record.pastedInEditor = event.target instanceof Node && document.querySelector('[data-testid="code-editor"]')?.contains(event.target) === true;
        event.preventDefault();
        event.stopImmediatePropagation();
      },
      { capture: true, once: true },
    );
  });
  await window.keyboard.press('ControlOrMeta+V');
  await expect.poll(() => window.evaluate(() => (globalThis as typeof globalThis & { pastedInEditor?: boolean }).pastedInEditor)).toBe(true);
  expect(errors).toEqual([]);
});
