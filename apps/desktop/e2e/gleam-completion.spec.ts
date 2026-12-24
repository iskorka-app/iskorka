import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { rmSync } from 'node:fs';

import { launchApp } from './app.ts';
import type { LaunchedApp } from './app.ts';
import { outputLine, seedProfile } from './elixir.ts';

// What the editor of a Gleam tab knows of the code: names, types and docs
// from the language server of the app's gleam. Nothing to install, no network.

let launched: LaunchedApp | undefined;
let root: string | undefined;

test.afterEach(async () => {
  await launched?.close();
  launched = undefined;
  if (root) rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  root = undefined;
});

async function launchGleam(code: string): Promise<LaunchedApp> {
  const seeded = seedProfile(code, { environment: 'gleam-js' });
  root = seeded.root;
  launched = await launchApp({ userDataDirectory: seeded.profile });
  return launched;
}

const DOCUMENT_END_KEY = process.platform === 'darwin' ? 'Meta+ArrowDown' : 'Control+End';

async function typeAtEnd(page: Page, text: string): Promise<void> {
  await page.getByTestId('code-editor').locator('.view-lines').click();
  await page.keyboard.press(DOCUMENT_END_KEY);
  await page.keyboard.type(text);
}

const suggestion = (page: Page, name: string) => page.locator('.suggest-widget .monaco-list-row').filter({ hasText: name });
const editorText = (page: Page): Promise<string> => page.getByTestId('code-editor').locator('.view-lines').innerText().then((text) => text.replaceAll('\u00a0', ' '));

test("should complete a stdlib module's functions as they are typed, and run the result", async ({}, testInfo) => {
  const { window: page, errors } = await launchGleam('import gleam/list\n');

  await typeAtEnd(page, 'list.');
  await expect(suggestion(page, 'list.append').first()).toBeVisible({ timeout: 15_000 });
  await page.keyboard.type('rev');
  await expect(suggestion(page, 'list.reverse').first()).toBeVisible();
  await testInfo.attach('completion', { body: await page.screenshot(), contentType: 'image/png' });
  await page.keyboard.press('Enter');
  await page.keyboard.type('([1, 2');

  await expect(outputLine(page, 2)).toHaveText('[2, 1]', { timeout: 15_000 });
  expect(errors).toEqual([]);
});

test('should import the module of a completed name, and take both back with one Undo', async () => {
  const { window: page, errors } = await launchGleam('let two = 2\n');

  await typeAtEnd(page, 'int.to_str');
  await expect(suggestion(page, 'int.to_string').first()).toBeVisible({ timeout: 15_000 });
  await page.keyboard.press('Enter');
  await expect.poll(() => editorText(page)).toContain('import gleam/int');
  await expect.poll(() => editorText(page)).toContain('int.to_string');

  await page.keyboard.press('ControlOrMeta+Z');
  await expect.poll(() => editorText(page)).not.toContain('import gleam/int');
  expect(await editorText(page)).not.toContain('int.to_string');
  expect(errors).toEqual([]);
});

test('should offer the modules after import and after a slash', async () => {
  const { window: page, errors } = await launchGleam('');

  await typeAtEnd(page, 'import ');
  await expect(suggestion(page, 'gleam/list').first()).toBeVisible({ timeout: 15_000 });
  await page.keyboard.type('gleam/');
  await expect(suggestion(page, 'gleam/dict').first()).toBeVisible();
  expect(errors).toEqual([]);
});
