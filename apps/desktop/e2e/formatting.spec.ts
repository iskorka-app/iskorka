import { expect, test } from '@playwright/test';
import type { ElectronApplication, Page } from '@playwright/test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { clickMenuItem, launchApp, openSettings } from './app.ts';
import type { LaunchedApp } from './app.ts';

// Prettier, and gleam format in Gleam tabs: Edit → Format Document, Shift+Alt+F, format on save, the
// Formatting settings, and a Prettier config file above the code.

let launched: LaunchedApp | undefined;
let root: string | undefined;

test.afterEach(async () => {
  await launched?.close();
  launched = undefined;
  if (root) rmSync(root, { recursive: true, force: true });
  root = undefined;
});

interface Setup {
  profile: string;
  project: string;
}

/** A profile with the given drafts and settings, and an empty project folder beside it. */
function setup(drafts: Array<{ id: string; code: string; logpoints?: number[]; environment?: string }> = [], settings?: Record<string, unknown>): Setup {
  root = mkdtempSync(path.join(os.tmpdir(), 'iskorka-e2e-format-'));
  const profile = path.join(root, 'profile');
  const project = path.join(root, 'project');
  mkdirSync(profile);
  mkdirSync(project);
  if (drafts.length > 0) writeFileSync(path.join(profile, 'drafts.json'), JSON.stringify({ open: drafts, activeId: drafts[0]?.id, closed: [] }));
  if (settings) writeFileSync(path.join(profile, 'settings.json'), JSON.stringify({ version: 2, ...settings }));
  return { profile, project };
}

function storedDraft(profile: string): { code?: string; logpoints?: number[] } {
  const state = JSON.parse(readFileSync(path.join(profile, 'drafts.json'), 'utf8')) as { open: Array<{ code?: string; logpoints?: number[] }> };
  return state.open[0] ?? {};
}

const outputLine = (window: Page, line: number) => window.locator(`[data-testid="output-line"][data-line="${line}"]`);
const activeTab = (window: Page) => window.locator('[data-testid="draft-tab"][data-active="true"]');
const editorLines = (window: Page) => window.getByTestId('code-editor').locator('.view-lines');

async function openFile(app: ElectronApplication, file: string): Promise<void> {
  await app.evaluate(({ dialog }, chosen) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [chosen] });
  }, file);
  await clickMenuItem(app, 'open-file');
}

async function typeAtEnd(window: Page, text: string): Promise<void> {
  await editorLines(window).click();
  await window.keyboard.press(process.platform === 'darwin' ? 'Meta+ArrowDown' : 'Control+End');
  await window.keyboard.type(text);
}

// Longer than Prettier's 80 columns, so the object breaks into lines and the logpoint below moves down.
const UNFORMATTED = "const settings = {alpha: 1, beta: [1, 2, 3], gamma: 'a string long enough to wrap the object'}\nsettings.alpha*2";
const FORMATTED = 'const settings = {\n  alpha: 1,\n  beta: [1, 2, 3],\n  gamma: "a string long enough to wrap the object",\n};\nsettings.alpha * 2;\n';

test('should format a draft from the Edit menu, keep its logpoint on its line and undo in one step', async ({}, testInfo) => {
  const { profile } = setup([{ id: 'messy', code: UNFORMATTED, logpoints: [2] }]);
  launched = await launchApp({ userDataDirectory: profile });
  const { app, window } = launched;
  await expect(outputLine(window, 2)).toHaveText('2');

  await clickMenuItem(app, 'format-document');
  await expect.poll(() => storedDraft(profile).code).toBe(FORMATTED);
  await expect.poll(() => storedDraft(profile).logpoints).toEqual([6]);
  await expect(outputLine(window, 6)).toHaveText('2');
  await testInfo.attach('formatted', { body: await window.screenshot(), contentType: 'image/png' });

  await editorLines(window).click();
  await window.keyboard.press('ControlOrMeta+Z');
  await expect.poll(() => storedDraft(profile).code).toBe(UNFORMATTED);
  expect(launched.errors).toEqual([]);
});

test('should format with Shift+Alt+F and the options of the Formatting settings', async () => {
  const { profile } = setup([{ id: 'quotes', code: 'const word = "hi"\nword.length' }]);
  launched = await launchApp({ userDataDirectory: profile });
  const { app, window } = launched;
  await expect(outputLine(window, 2)).toHaveText('2');

  await openSettings(app, window, 'formatting');
  await window.getByTestId('format-semicolons').uncheck();
  await window.getByTestId('format-single-quote').check();
  await window.keyboard.press('Escape');
  await expect(window.getByTestId('settings')).toBeHidden();

  await editorLines(window).click();
  await window.keyboard.press('Shift+Alt+F');
  await expect.poll(() => storedDraft(profile).code).toBe("const word = 'hi'\nword.length\n");
  const saved = JSON.parse(readFileSync(path.join(profile, 'settings.json'), 'utf8')) as Record<string, unknown>;
  expect(saved).toMatchObject({ formatSemicolons: false, formatSingleQuote: true });
  expect(launched.errors).toEqual([]);
});

test('should format a file on save with the .prettierrc of a folder above it', async ({}, testInfo) => {
  const { profile, project } = setup([], { formatOnSave: true });
  writeFileSync(path.join(project, '.prettierrc'), 'semi: false\nsingleQuote: true\n');
  const script = path.join(project, 'src', 'main.ts');
  mkdirSync(path.dirname(script));
  writeFileSync(script, 'const greeting = "hi";\ngreeting.length');
  launched = await launchApp({ userDataDirectory: profile });
  const { app, window } = launched;
  await openFile(app, script);
  await expect(outputLine(window, 2)).toHaveText('2');

  await typeAtEnd(window, '*2');
  await expect(activeTab(window)).toHaveAttribute('data-unsaved', 'true');
  await clickMenuItem(app, 'save');
  await expect.poll(() => readFileSync(script, 'utf8')).toBe("const greeting = 'hi'\ngreeting.length * 2\n");
  await expect(activeTab(window)).toHaveAttribute('data-unsaved', 'false');
  await expect(outputLine(window, 2)).toHaveText('4');
  await testInfo.attach('saved', { body: await window.screenshot(), contentType: 'image/png' });
  expect(launched.errors).toEqual([]);
});

test('should save code Prettier cannot parse as it is and say why until the next edit', async ({}, testInfo) => {
  const { profile, project } = setup([], { formatOnSave: true });
  const script = path.join(project, 'main.ts');
  writeFileSync(script, '1 + 1');
  launched = await launchApp({ userDataDirectory: profile });
  const { app, window } = launched;
  await openFile(app, script);
  await expect(outputLine(window, 1)).toHaveText('2');

  await typeAtEnd(window, '\nconst = 2');
  await clickMenuItem(app, 'save');
  // A one-line file gets the platform's line break from the editor: CRLF on Windows.
  await expect.poll(() => readFileSync(script, 'utf8').replaceAll('\r\n', '\n')).toBe('1 + 1\nconst = 2');
  await expect(activeTab(window)).toHaveAttribute('data-unsaved', 'false');
  await expect(window.getByTestId('format-notice')).toContainText('Not formatted:');
  await testInfo.attach('not formatted', { body: await window.screenshot(), contentType: 'image/png' });

  await window.keyboard.press('Backspace');
  await expect(window.getByTestId('format-notice')).toHaveCount(0);
  expect(launched.errors).toEqual([]);
});

test('should not run a Prettier config that is code, and leave the code as it is', async () => {
  const { profile, project } = setup();
  writeFileSync(path.join(project, 'prettier.config.js'), 'module.exports = { semi: false }\n');
  const script = path.join(project, 'main.js');
  writeFileSync(script, 'const  spaced  =  1');
  launched = await launchApp({ userDataDirectory: profile });
  const { app, window } = launched;
  await openFile(app, script);
  await expect(activeTab(window)).toHaveAttribute('data-unsaved', 'false');

  await clickMenuItem(app, 'format-document');
  await expect(window.getByTestId('format-notice')).toContainText('prettier.config.js');
  // The reason and the config's path take several lines: the notice grows with them, over neither the tabs nor the code.
  const notice = await window.getByTestId('format-notice').boundingBox();
  const text = await window.getByTestId('format-notice').locator('.editor-banner-text').boundingBox();
  if (!notice || !text) throw new Error('the notice is not laid out');
  expect(text.height).toBeGreaterThan(20);
  expect(text.y).toBeGreaterThanOrEqual(notice.y);
  expect(text.y + text.height).toBeLessThanOrEqual(notice.y + notice.height);
  await expect(activeTab(window)).toHaveAttribute('data-unsaved', 'false');
  await window.getByTestId('format-notice-dismiss').click();
  await expect(window.getByTestId('format-notice')).toHaveCount(0);
  expect(launched.errors).toEqual([]);
});

const UNFORMATTED_GLEAM = 'import gleam/list\nlet xs=[1,2] //?\npub fn double(x){x*2}\nxs|>list.map(double)';
const FORMATTED_GLEAM = 'import gleam/list\n\nlet xs = [1, 2] //?\n\npub fn double(x) {\n  x * 2\n}\n\nxs |> list.map(double)\n';

test('should format a Gleam script, keep what its lines show and undo in one step', async ({}, testInfo) => {
  const { profile } = setup([{ id: 'gleam', code: UNFORMATTED_GLEAM, environment: 'gleam-js' }]);
  launched = await launchApp({ userDataDirectory: profile });
  const { app, window } = launched;
  await expect(outputLine(window, 2)).toHaveText('[1, 2]', { timeout: 15_000 });
  await testInfo.attach('before', { body: await window.screenshot(), contentType: 'image/png' });

  await clickMenuItem(app, 'format-document');
  await expect.poll(() => storedDraft(profile).code).toBe(FORMATTED_GLEAM);
  await expect(outputLine(window, 3)).toHaveText('[1, 2]');
  await expect(outputLine(window, 9)).toHaveText('[2, 4]');
  await testInfo.attach('formatted', { body: await window.screenshot(), contentType: 'image/png' });

  await editorLines(window).click();
  await window.keyboard.press('ControlOrMeta+Z');
  await expect.poll(() => storedDraft(profile).code).toBe(UNFORMATTED_GLEAM);
  expect(launched.errors).toEqual([]);
});

test('should format a Gleam file on save, and save one with a syntax error as it is', async ({}, testInfo) => {
  const { profile, project } = setup([], { formatOnSave: true });
  const script = path.join(project, 'main.gleam');
  writeFileSync(script, 'let a=1\na');
  launched = await launchApp({ userDataDirectory: profile });
  const { app, window } = launched;
  await openFile(app, script);
  await expect(outputLine(window, 2)).toHaveText('1', { timeout: 15_000 });

  await typeAtEnd(window, '+2');
  await clickMenuItem(app, 'save');
  await expect.poll(() => readFileSync(script, 'utf8')).toBe('let a = 1\na + 2\n');
  await expect(outputLine(window, 2)).toHaveText('3');

  await typeAtEnd(window, 'let = 2');
  await clickMenuItem(app, 'save');
  await expect.poll(() => readFileSync(script, 'utf8').replaceAll('\r\n', '\n')).toBe('let a = 1\na + 2\nlet = 2');
  await expect(window.getByTestId('format-notice')).toContainText('Not formatted: Syntax error: I was not expecting this (line 3)');
  await testInfo.attach('not formatted', { body: await window.screenshot(), contentType: 'image/png' });
  expect(launched.errors).toEqual([]);
});
