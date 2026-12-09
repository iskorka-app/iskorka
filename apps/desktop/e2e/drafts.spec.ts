import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { clickMenuItem, launchApp } from './app.ts';
import type { LaunchedApp } from './app.ts';

let launched: LaunchedApp | undefined;
let sharedProfile: string | undefined;

test.afterEach(async () => {
  await launched?.close();
  launched = undefined;
  if (sharedProfile) rmSync(sharedProfile, { recursive: true, force: true });
  sharedProfile = undefined;
});

const outputLine = (window: Page, line: number) => window.locator(`[data-testid="output-line"][data-line="${line}"]`);
const tabs = (window: Page) => window.getByTestId('draft-tab');
const activeTab = (window: Page) => window.locator('[data-testid="draft-tab"][data-active="true"]');
const editorText = (window: Page) => window.getByTestId('code-editor').locator('.view-lines');

async function typeLines(window: Page, lines: string[]): Promise<void> {
  await window.getByTestId('code-editor').locator('.view-lines').click();
  for (const [index, line] of lines.entries()) {
    if (index > 0) await window.keyboard.press('Enter');
    await window.keyboard.type(line);
  }
}

interface StoredState {
  activeId: string;
  open: Array<{ id: string; code: string }>;
}

/** Reads the saved drafts; empty until the app has saved for the first time. */
function storedDrafts(profile: string): StoredState {
  const file = path.join(profile, 'drafts.json');
  return existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as StoredState) : { activeId: '', open: [] };
}

test('should keep code and output separate for each draft', async ({}, testInfo) => {
  launched = await launchApp();
  const { window, errors } = launched;
  await typeLines(window, ['1 + 2']);
  await expect(outputLine(window, 1)).toHaveText('3');

  await window.getByTestId('new-draft').click();
  await expect(tabs(window)).toHaveCount(2);
  await typeLines(window, ['4 * 5']);
  await expect(outputLine(window, 1)).toHaveText('20');

  await tabs(window).first().getByTestId('draft-title').click();
  await expect(editorText(window)).toContainText('1 + 2');
  await expect(outputLine(window, 1)).toHaveText('3');
  await testInfo.attach('two drafts', { body: await window.screenshot(), contentType: 'image/png' });
  expect(errors).toEqual([]);
});

test('should title a draft by its first line until it is renamed', async () => {
  launched = await launchApp();
  const { window, errors } = launched;
  await typeLines(window, ["const greeting = 'hi'"]);
  await expect(activeTab(window).getByTestId('draft-title')).toHaveText("const greeting = 'hi'");

  await activeTab(window).getByTestId('draft-title').dblclick();
  await window.getByTestId('draft-rename').fill('Greeting');
  await window.keyboard.press('Enter');
  await expect(activeTab(window).getByTestId('draft-title')).toHaveText('Greeting');
  expect(errors).toEqual([]);
});

test('should bring a closed draft back with its code', async () => {
  launched = await launchApp();
  const { app, window, errors } = launched;
  await typeLines(window, ['1 + 2']);
  await window.getByTestId('new-draft').click();
  await typeLines(window, ['2 + 2']);
  await expect(outputLine(window, 1)).toHaveText('4');

  await activeTab(window).getByTestId('close-draft').click();
  await expect(tabs(window)).toHaveCount(1);
  await expect(outputLine(window, 1)).toHaveText('3');

  await clickMenuItem(app, 'reopen-draft');
  await expect(tabs(window)).toHaveCount(2);
  await expect(editorText(window)).toContainText('2 + 2');
  await expect(outputLine(window, 1)).toHaveText('4');
  expect(errors).toEqual([]);
});

test('should restore drafts, the active one and their output after a restart', async ({}, testInfo) => {
  sharedProfile = mkdtempSync(path.join(os.tmpdir(), 'iskorka-e2e-profile-'));
  launched = await launchApp({ userDataDirectory: sharedProfile });
  await typeLines(launched.window, ['1 + 2']);
  await launched.window.getByTestId('new-draft').click();
  await typeLines(launched.window, ["'second'"]);
  await expect(outputLine(launched.window, 1)).toHaveText('second');
  await expect.poll(() => storedDrafts(sharedProfile as string).open.map((draft) => draft.code)).toEqual(['1 + 2', "'second'"]);
  await launched.close();

  launched = await launchApp({ userDataDirectory: sharedProfile });
  const { window, errors } = launched;
  await expect(tabs(window)).toHaveCount(2);
  await expect(editorText(window)).toContainText("'second'");
  await expect(outputLine(window, 1)).toHaveText('second');
  await tabs(window).first().getByTestId('draft-title').click();
  await expect(outputLine(window, 1)).toHaveText('3');
  await testInfo.attach('restored', { body: await window.screenshot(), contentType: 'image/png' });
  expect(errors).toEqual([]);
});

test("should run a draft in its own working directory", async () => {
  launched = await launchApp();
  const { window, userDataDirectory, errors } = launched;
  await typeLines(window, ["import { writeFileSync } from 'node:fs'", "writeFileSync('./out.json', '{}')", 'process.cwd()']);

  // drafts.json is written after a short pause in typing.
  await expect.poll(() => storedDrafts(userDataDirectory).open[0]?.code ?? '').toContain('process.cwd()');
  const draftId = storedDrafts(userDataDirectory).activeId;
  const workingDirectory = path.join(realpathSync(userDataDirectory), 'drafts', draftId);
  await expect(outputLine(window, 3)).toHaveText(workingDirectory);
  expect(existsSync(path.join(workingDirectory, 'out.json'))).toBe(true);
  expect(errors).toEqual([]);
});

test('should keep the last edit when the app quits right after typing', async () => {
  sharedProfile = mkdtempSync(path.join(os.tmpdir(), 'iskorka-e2e-profile-'));
  launched = await launchApp({ userDataDirectory: sharedProfile });
  await typeLines(launched.window, ['42 + 1']);
  // Quit at once, skipping the helper's screenshot so the 300 ms debounced save
  // cannot fire first: only the pagehide flush can have saved the edit.
  await launched.app.close();

  launched = await launchApp({ userDataDirectory: sharedProfile });
  await expect(editorText(launched.window)).toContainText('42 + 1');
  await expect(outputLine(launched.window, 1)).toHaveText('43');
  expect(launched.errors).toEqual([]);
});

test('should not leave an engine host behind when a connect is cancelled before the host starts', async () => {
  launched = await launchApp();
  const { app, window: page, errors } = launched;
  await typeLines(page, ['1 + 2']);
  await expect(outputLine(page, 1)).toHaveText('3');
  const engineHosts = () =>
    app.evaluate(({ app: electronApp }) => electronApp.getAppMetrics().filter((metric) => metric.name === 'iskorka-engine-js').length);

  // What React StrictMode does on mount (connect, disconnect, connect in one
  // tick), condensed: the disconnect reaches main before the host has spawned.
  // A Browser draft's host comes with a page, which must go with it.
  const browserPages = () =>
    app.evaluate(({ session, webContents }) => webContents.getAllWebContents().filter((contents) => contents.session !== session.defaultSession).length);
  await page.evaluate(() => {
    for (let round = 0; round < 6; round += 1) {
      window.iskorka.connectEngine(`race-${round}`, undefined, round % 2 === 0 ? 'node' : 'browser', crypto.randomUUID());
      window.iskorka.disconnectEngine(`race-${round}`);
    }
  });
  await page.waitForTimeout(2000);
  await expect.poll(engineHosts).toBe(1);
  await expect.poll(browserPages).toBe(0);
  expect(errors).toEqual([]);
});
