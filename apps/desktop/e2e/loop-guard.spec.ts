import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { launchApp, openSettings } from './app.ts';
import type { LaunchedApp } from './app.ts';

let launched: LaunchedApp | undefined;
let profile: string | undefined;

test.afterEach(async () => {
  await launched?.close();
  launched = undefined;
  if (profile) rmSync(profile, { recursive: true, force: true });
  profile = undefined;
});

/** Default limit plus the time to type, run and show the error. */
const GUARD_ERROR_TIMEOUT_MS = 5000;

async function typeCode(window: Page, code: string): Promise<void> {
  await window.getByTestId('code-editor').locator('.view-lines').click();
  await window.keyboard.type(code);
}

const lineError = (window: Page, line: number) => window.locator(`[data-testid="output-line"][data-line="${line}"] [data-testid="line-error"]`);
const runStatus = (window: Page) => window.getByTestId('run-button');

test('should stop an endless loop after about a second with an error on its line', async () => {
  launched = await launchApp();
  const { window } = launched;
  await typeCode(window, 'while (true) {}');
  await expect(lineError(window, 1)).toContainText('LoopGuardError', { timeout: GUARD_ERROR_TIMEOUT_MS });
  await expect(runStatus(window)).toHaveAttribute('data-status', 'failed');
});

test('should let a loop of a million iterations finish', async () => {
  launched = await launchApp();
  const { window } = launched;
  await typeCode(window, 'let total = 0; for (let i = 0; i < 1e6; i++) total++; total');
  await expect(window.locator('[data-testid="output-line"][data-line="1"]')).toHaveText('1000000');
  await expect(runStatus(window)).toHaveAttribute('data-status', 'completed');
});

test('should leave only Stop when the loop guard is off', async () => {
  profile = mkdtempSync(path.join(os.tmpdir(), 'iskorka-e2e-guard-'));
  writeFileSync(path.join(profile, 'settings.json'), JSON.stringify({ loopGuardMode: 'off' }));
  launched = await launchApp({ userDataDirectory: profile });
  const { window } = launched;
  // At once, not key by key: on a slow machine autorun would also run
  // `while (tru` and leave its ReferenceError on screen while the loop runs.
  await window.getByTestId('code-editor').locator('.view-lines').click();
  await window.keyboard.insertText('while (true) {}');
  await expect(runStatus(window)).toHaveAttribute('data-status', 'running');
  // Well past the default limit, the loop is still running.
  await window.waitForTimeout(2500);
  await expect(runStatus(window)).toHaveAttribute('data-status', 'running');
  await expect(lineError(window, 1)).toHaveCount(0);
  await window.getByTestId('run-button').click();
  await expect(runStatus(window)).toHaveAttribute('data-status', 'stopped');
});

test('should stop a loop past the iteration limit set in the settings', async () => {
  launched = await launchApp();
  const { app, window } = launched;
  await openSettings(app, window, 'run');
  await window.getByTestId('loop-guard-mode').selectOption('iterations');
  await window.getByTestId('loop-guard-iterations').fill('1000');
  await window.keyboard.press('Escape');

  await typeCode(window, 'let n = 0; for (let i = 0; i < 5000; i++) n++');
  await expect(lineError(window, 1)).toContainText('over 1000 iterations');
});
