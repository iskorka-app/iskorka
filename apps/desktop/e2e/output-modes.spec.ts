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

/** Starts the app with these settings already saved, as after an earlier session. */
async function launchWithSettings(settings: Record<string, unknown>): Promise<LaunchedApp> {
  profile = mkdtempSync(path.join(os.tmpdir(), 'iskorka-e2e-modes-'));
  writeFileSync(path.join(profile, 'settings.json'), JSON.stringify(settings));
  launched = await launchApp({ userDataDirectory: profile });
  return launched;
}

async function typeLines(window: Page, lines: string[]): Promise<void> {
  await window.getByTestId('code-editor').locator('.view-lines').click();
  for (const [index, line] of lines.entries()) {
    if (index > 0) await window.keyboard.press('Enter');
    await window.keyboard.type(line);
  }
}

const outputLine = (window: Page, line: number) => window.locator(`[data-testid="output-line"][data-line="${line}"]`);
const inlineValues = (window: Page) => window.getByTestId('code-editor').locator('.inline-value');

test('should show undefined from auto-log once Show Undefined is turned on', async () => {
  launched = await launchApp();
  const { app, window } = launched;
  await typeLines(window, ['let x', 'x', '1 + 2']);
  await expect(outputLine(window, 3)).toHaveText('3');
  await expect(outputLine(window, 2)).toHaveCount(0);

  await openSettings(app, window, 'general');
  await window.getByTestId('show-undefined').check();
  await window.keyboard.press('Escape');
  await expect(outputLine(window, 2)).toHaveText('undefined');
  expect(launched.errors).toEqual([]);
});

test('should show values inline and hide the output pane in inline mode', async ({}, testInfo) => {
  const { window, errors } = await launchWithSettings({ outputMode: 'inline' });
  await typeLines(window, ['1 + 2', "process.stdout.write('raw\\n')"]);
  await expect(inlineValues(window).first()).toHaveText(/^\s*3$/);
  await expect(window.getByTestId('output-pane')).toHaveCount(0);
  // Output with no line has nowhere else to go, so it sits under the editor.
  await expect(window.getByTestId('output-footer').getByTestId('unattributed-entry')).toHaveText('raw');
  await testInfo.attach('inline values', { body: await window.screenshot(), contentType: 'image/png' });
  expect(errors).toEqual([]);
});

test('should show an error inline on its line', async () => {
  const { window } = await launchWithSettings({ outputMode: 'inline' });
  await typeLines(window, ['1 + 1', "throw new Error('boom')"]);
  // Monaco renders spaces as non-breaking ones, hence \s.
  await expect(window.getByTestId('code-editor').locator('.inline-error')).toHaveText(/Error:\sboom/);
});

test('should cut a long inline value to about 150 characters without word wrap', async () => {
  const { window } = await launchWithSettings({ outputMode: 'inline', wordWrap: false });
  await typeLines(window, ["'x'.repeat(400)"]);
  await expect(inlineValues(window).first()).toBeVisible();
  // Monaco splits a long injected text into several spans.
  await expect.poll(async () => (await inlineValues(window).allTextContents()).join('').trim()).toHaveLength(150);
});

test('should wrap a long inline value whole with its line under word wrap', async () => {
  const { window } = await launchWithSettings({ outputMode: 'inline' });
  await typeLines(window, ["'x'.repeat(400)"]);
  await expect(inlineValues(window).first()).toBeVisible();
  await expect.poll(async () => (await inlineValues(window).allTextContents()).join('').trim()).toBe('x'.repeat(400));
  // One line of code, drawn in several rows.
  await expect(window.getByTestId('code-editor').locator('.view-lines .view-line')).not.toHaveCount(1);
});

test('should show values both in the pane and inline in both mode', async () => {
  const { window, errors } = await launchWithSettings({ outputMode: 'both' });
  await typeLines(window, ['2 * 21']);
  await expect(outputLine(window, 1)).toHaveText('42');
  await expect(inlineValues(window)).toHaveText(/^\s*42$/);
  expect(errors).toEqual([]);
});

test('should switch from the pane to inline values without a restart', async () => {
  launched = await launchApp();
  const { app, window } = launched;
  await typeLines(window, ['2 * 21']);
  await expect(outputLine(window, 1)).toHaveText('42');
  await expect(inlineValues(window)).toHaveCount(0);

  await openSettings(app, window, 'general');
  await window.getByTestId('output-mode-inline').check();
  await window.keyboard.press('Escape');
  await expect(inlineValues(window)).toHaveText(/^\s*42$/);
  await expect(window.getByTestId('output-pane')).toHaveCount(0);
});
