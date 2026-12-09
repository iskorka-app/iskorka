import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { clickMenuItem, launchApp } from './app.ts';
import type { LaunchedApp } from './app.ts';

let launched: LaunchedApp | undefined;
let profile: string | undefined;

test.afterEach(async () => {
  await launched?.close();
  launched = undefined;
  if (profile) rmSync(profile, { recursive: true, force: true });
  profile = undefined;
});

// Monaco moves the cursor to the start of the document with Cmd+Up on macOS and Ctrl+Home elsewhere.
const DOCUMENT_START_KEY = process.platform === 'darwin' ? 'Meta+ArrowUp' : 'Control+Home';
const LOOP = ['for (let i = 0; i < 3; i++) {', '  const square = i * i', '}'].join('\n');

function seedDraft(code: string): string {
  profile = mkdtempSync(path.join(os.tmpdir(), 'iskorka-e2e-logpoints-'));
  writeFileSync(path.join(profile, 'drafts.json'), JSON.stringify({ open: [{ id: 'loop', code }], activeId: 'loop', closed: [] }));
  return profile;
}

function storedLogpoints(profileDirectory: string): number[] | undefined {
  const file = path.join(profileDirectory, 'drafts.json');
  if (!existsSync(file)) return undefined;
  const state = JSON.parse(readFileSync(file, 'utf8')) as { open: Array<{ logpoints?: number[] }> };
  return state.open[0]?.logpoints;
}

const outputLine = (window: Page, line: number) => window.locator(`[data-testid="output-line"][data-line="${line}"]`);
const glyphs = (window: Page) => window.getByTestId('code-editor').locator('.logpoint-glyph');

/** Clicks the glyph margin (left of the line numbers) beside a line, as a user does to set a breakpoint. */
async function clickGutter(window: Page, line: number): Promise<void> {
  const editor = window.getByTestId('code-editor');
  const margin = await editor.locator('.margin').boundingBox();
  const lineBox = await editor.locator('.view-line').first().boundingBox();
  if (!margin || !lineBox) throw new Error('editor is not laid out');
  await window.mouse.click(margin.x + 6, margin.y + (line - 0.5) * lineBox.height);
}

test('should show a logpoint entry on every pass and keep it on its code when lines are added above', async ({}, testInfo) => {
  const profileDirectory = seedDraft(LOOP);
  launched = await launchApp({ userDataDirectory: profileDirectory });
  const { window } = launched;
  await expect(window.getByTestId('run-button')).toHaveAttribute('data-status', 'completed');

  await clickGutter(window, 2);
  await expect(glyphs(window)).toHaveCount(1);
  // const shows the assigned value, once per iteration.
  await expect(outputLine(window, 2)).toHaveText('0  1  4');
  await testInfo.attach('logpoint', { body: await window.screenshot(), contentType: 'image/png' });

  await window.getByTestId('code-editor').locator('.view-lines').click();
  await window.keyboard.press(DOCUMENT_START_KEY);
  await window.keyboard.type('// squares');
  await window.keyboard.press('Enter');
  await expect(outputLine(window, 3)).toHaveText('0  1  4');
  await expect(outputLine(window, 2)).toHaveCount(0);
  await expect.poll(() => storedLogpoints(profileDirectory)).toEqual([3]);
  expect(launched.errors).toEqual([]);
  await launched.close();

  launched = await launchApp({ userDataDirectory: profileDirectory });
  await expect(glyphs(launched.window)).toHaveCount(1);
  await expect(outputLine(launched.window, 3)).toHaveText('0  1  4');
  expect(launched.errors).toEqual([]);
});

test('should remove a logpoint with a second click and toggle one at the cursor from the menu', async () => {
  launched = await launchApp({ userDataDirectory: seedDraft(LOOP) });
  const { app, window } = launched;
  await expect(window.getByTestId('run-button')).toHaveAttribute('data-status', 'completed');

  await clickGutter(window, 2);
  await expect(outputLine(window, 2)).toHaveText('0  1  4');
  await clickGutter(window, 2);
  await expect(glyphs(window)).toHaveCount(0);
  await expect(outputLine(window, 2)).toHaveCount(0);

  // F9: the cursor is on line 2 after a click on its code.
  await window.getByTestId('code-editor').locator('.view-line').nth(1).click();
  await clickMenuItem(app, 'toggle-logpoint');
  await expect(outputLine(window, 2)).toHaveText('0  1  4');
  expect(launched.errors).toEqual([]);
});

test('should remove all logpoints of the draft at once', async () => {
  const code = ['const a = 1', 'const b = a + 1', 'const c = b + 1'].join('\n');
  launched = await launchApp({ userDataDirectory: seedDraft(code) });
  const { app, window } = launched;
  await expect(window.getByTestId('run-button')).toHaveAttribute('data-status', 'completed');
  await clickGutter(window, 1);
  await clickGutter(window, 3);
  await expect(glyphs(window)).toHaveCount(2);
  await expect(outputLine(window, 3)).toHaveText('3');

  await clickMenuItem(app, 'clear-logpoints');
  await expect(glyphs(window)).toHaveCount(0);
  await expect(outputLine(window, 3)).toHaveCount(0);
});
