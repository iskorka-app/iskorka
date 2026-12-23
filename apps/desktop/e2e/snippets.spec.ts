import { expect, test } from '@playwright/test';
import type { ElectronApplication, Page } from '@playwright/test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { clickMenuItem, launchApp } from './app.ts';
import type { LaunchedApp } from './app.ts';

// Snippets: a Markdown file per snippet in the snippets folder, offered by
// name in the completion list, managed in the Snippets panel.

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
  snippets: string;
  project: string;
}

/** A profile with one draft and snippet files (file name → text), and a project folder beside it. */
function setup(code: string, files: Record<string, string> = {}): Setup {
  root = mkdtempSync(path.join(os.tmpdir(), 'iskorka-e2e-snippets-'));
  const profile = path.join(root, 'profile');
  const snippets = path.join(profile, 'snippets');
  const project = path.join(root, 'project');
  mkdirSync(snippets, { recursive: true });
  mkdirSync(project);
  writeFileSync(path.join(profile, 'drafts.json'), JSON.stringify({ open: [{ id: 'draft', code }], activeId: 'draft', closed: [] }));
  for (const [name, text] of Object.entries(files)) writeFileSync(path.join(snippets, name), text);
  return { profile, snippets, project };
}

const snippetFile = (name: string, description: string, language: string, body: string): string =>
  `---\nname: ${name}\ndescription: ${description}\n---\n\n\`\`\`${language}\n${body}\n\`\`\`\n`;

interface StoredState {
  open: Array<{ id: string; code: string; title?: string }>;
  activeId: string;
}

const storedState = (profile: string): StoredState => JSON.parse(readFileSync(path.join(profile, 'drafts.json'), 'utf8')) as StoredState;
const activeCode = (profile: string): string | undefined => {
  const state = storedState(profile);
  return state.open.find((draft) => draft.id === state.activeId)?.code;
};

const editorLines = (window: Page) => window.getByTestId('code-editor').locator('.view-lines');
const suggestion = (window: Page, name: string) => window.locator('.suggest-widget .monaco-list-row').filter({ hasText: name });
const snippetItem = (window: Page, id: string) => window.locator(`[data-testid="snippet-item"][data-id="${id}"]`);
const DOCUMENT_START_KEY = process.platform === 'darwin' ? 'Meta+ArrowUp' : 'Control+Home';
const DOCUMENT_END_KEY = process.platform === 'darwin' ? 'Meta+ArrowDown' : 'Control+End';

async function openSnippetsPanel(window: Page): Promise<void> {
  await window.getByTestId('activity-snippets').click();
  await expect(window.getByTestId('snippets-panel')).toBeVisible();
}

async function answerMessageBox(app: ElectronApplication, response: number): Promise<void> {
  await app.evaluate(({ dialog }, answer) => {
    dialog.showMessageBox = async () => ({ response: answer, checkboxChecked: false });
  }, response);
}

test('should make a snippet of the selection from the panel and write its file', async ({}, testInfo) => {
  const { profile, snippets } = setup('const answer = 40 + 2\nanswer');
  launched = await launchApp({ userDataDirectory: profile });
  const { window } = launched;
  await openSnippetsPanel(window);
  await expect(window.getByTestId('snippet-new')).toBeDisabled();

  await editorLines(window).click();
  await window.keyboard.press('ControlOrMeta+A');
  await expect(window.getByTestId('snippet-new')).toBeEnabled();
  await window.getByTestId('snippet-new').click();
  await window.getByTestId('snippet-name').fill('The Answer');
  await window.getByTestId('snippet-description').fill('Forty-two, computed');
  await window.getByTestId('snippet-save').click();

  await expect(snippetItem(window, 'the-answer.md')).toContainText('Forty-two, computed');
  expect(readFileSync(path.join(snippets, 'the-answer.md'), 'utf8')).toBe(snippetFile('The Answer', 'Forty-two, computed', 'ts', 'const answer = 40 + 2\nanswer'));
  await testInfo.attach('snippets panel', { body: await window.screenshot(), contentType: 'image/png' });
  expect(launched.errors).toEqual([]);
});

test('should save the selection as a snippet from the editor context menu', async () => {
  const { profile, snippets } = setup('const greeting = "hi"');
  launched = await launchApp({ userDataDirectory: profile });
  const { window } = launched;
  await editorLines(window).click();
  await window.keyboard.press('ControlOrMeta+A');
  // On the selected text: a right click elsewhere moves the cursor and drops the selection.
  await window.getByTestId('code-editor').locator('.view-line').first().click({ button: 'right', position: { x: 30, y: 8 } });
  // Pointing at the item focuses it; Enter picks it. A synthetic click does not reach Monaco's menu in the invisible test window.
  await window.getByRole('menuitem', { name: 'Save Selection as Snippet…' }).hover();
  await window.keyboard.press('Enter');
  await expect(window.getByTestId('snippets-panel')).toBeVisible();
  await window.getByTestId('snippet-name').fill('Greeting');
  await window.getByTestId('snippet-name').press('Enter');
  await expect(snippetItem(window, 'greeting.md')).toBeVisible();
  expect(readFileSync(path.join(snippets, 'greeting.md'), 'utf8')).toBe(snippetFile('Greeting', '', 'ts', 'const greeting = "hi"'));
  expect(launched.errors).toEqual([]);
});

// `${amount}` and `$1` would be placeholders in Monaco's snippet syntax; a body is plain text.
const LITERAL_BODY = 'const price = `${amount}$1`\nconsole.log(price)';

test('should insert a snippet chosen by name in the completion list, literally and indented', async ({}, testInfo) => {
  const { profile } = setup('function show(amount) {\n  \n}', { 'literal.md': snippetFile('Literal Template', 'Keeps the dollars', 'js', LITERAL_BODY) });
  launched = await launchApp({ userDataDirectory: profile });
  const { window } = launched;
  await editorLines(window).click();
  await window.keyboard.press(DOCUMENT_START_KEY);
  await window.keyboard.press('ArrowDown');
  await window.keyboard.press('End');
  await window.keyboard.type('Literal');
  await expect(suggestion(window, 'Literal Template')).toBeVisible();
  await testInfo.attach('completion', { body: await window.screenshot(), contentType: 'image/png' });
  await suggestion(window, 'Literal Template').click();
  await expect.poll(() => activeCode(profile)).toBe('function show(amount) {\n  const price = `${amount}$1`\n  console.log(price)\n}');
  expect(launched.errors).toEqual([]);
});

test('should put a snippet at the cursor from the panel and open one in a new tab', async () => {
  const { profile } = setup('// start\n', { 'sum.md': snippetFile('Sum', 'Adds two numbers', 'ts', 'const sum = (a: number, b: number) => a + b') });
  launched = await launchApp({ userDataDirectory: profile });
  const { window } = launched;
  await editorLines(window).click();
  await window.keyboard.press(DOCUMENT_END_KEY);
  await openSnippetsPanel(window);
  await snippetItem(window, 'sum.md').getByTestId('snippet-insert').click();
  await expect.poll(() => activeCode(profile)).toBe('// start\nconst sum = (a: number, b: number) => a + b');

  await snippetItem(window, 'sum.md').getByTestId('snippet-open-tab').click();
  await expect(window.locator('[data-testid="draft-tab"][data-active="true"]')).toContainText('Sum');
  await expect.poll(() => activeCode(profile)).toBe('const sum = (a: number, b: number) => a + b');
  expect(storedState(profile).open).toHaveLength(2);
  expect(launched.errors).toEqual([]);
});

test('should offer only JavaScript snippets in a JavaScript file', async () => {
  const { profile, project } = setup('', {
    'typed.md': snippetFile('Typed Helper', '', 'ts', 'const typed: number = 1'),
    'plain.md': snippetFile('Plain Helper', '', 'js', 'const plain = 1'),
  });
  const script = path.join(project, 'main.js');
  writeFileSync(script, '');
  launched = await launchApp({ userDataDirectory: profile });
  const { app, window } = launched;
  await app.evaluate(({ dialog }, chosen) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [chosen] });
  }, script);
  await clickMenuItem(app, 'open-file');
  await expect(window.locator('[data-testid="draft-tab"][data-active="true"]')).toContainText('main.js');
  await editorLines(window).click();
  await window.keyboard.type('Helper');
  await expect(suggestion(window, 'Plain Helper')).toBeVisible();
  await expect(suggestion(window, 'Typed Helper')).toHaveCount(0);
  expect(launched.errors).toEqual([]);
});

test('should offer only Gleam snippets in a Gleam tab', async () => {
  const { profile } = setup('', {
    'gleam.md': snippetFile('Gleam Helper', 'Doubles a number', 'gleam', 'let double = fn(x) { x * 2 }\ndouble(21)'),
    'plain.md': snippetFile('Plain Helper', '', 'js', 'const plain = 1'),
  });
  writeFileSync(path.join(profile, 'drafts.json'), JSON.stringify({ open: [{ id: 'draft', code: '', environment: 'gleam-js' }], activeId: 'draft', closed: [] }));
  launched = await launchApp({ userDataDirectory: profile });
  const { window } = launched;
  await editorLines(window).click();
  await window.keyboard.type('Helper');
  await expect(suggestion(window, 'Gleam Helper')).toBeVisible();
  await expect(suggestion(window, 'Plain Helper')).toHaveCount(0);
  await suggestion(window, 'Gleam Helper').click();
  // An empty tab takes the system's line breaks: CRLF on Windows.
  await expect.poll(() => activeCode(profile)?.replaceAll('\r\n', '\n')).toBe('let double = fn(x) { x * 2 }\ndouble(21)');
  await expect(window.locator('[data-testid="output-line"][data-line="2"]')).toHaveText('42', { timeout: 15_000 });
  expect(launched.errors).toEqual([]);
});

test('should rename a snippet with its file, refuse a taken name and find it by search', async () => {
  const { profile, snippets } = setup('', {
    'fetch-json.md': snippetFile('Fetch JSON', 'Fetches a URL', 'ts', 'await fetch(url)'),
    'sum.md': snippetFile('Sum', 'Adds two numbers', 'ts', 'a + b'),
  });
  launched = await launchApp({ userDataDirectory: profile });
  const { window } = launched;
  await openSnippetsPanel(window);
  await snippetItem(window, 'fetch-json.md').getByTestId('snippet-rename').click();
  await window.getByTestId('snippet-name').fill('sum');
  await window.getByTestId('snippet-save').click();
  await expect(window.getByTestId('snippet-error')).toHaveText('There is a snippet named “sum” already');

  await window.getByTestId('snippet-name').fill('Load JSON');
  await window.getByTestId('snippet-save').click();
  await expect(snippetItem(window, 'load-json.md')).toContainText('Load JSON');
  expect(existsSync(path.join(snippets, 'fetch-json.md'))).toBe(false);
  expect(readFileSync(path.join(snippets, 'load-json.md'), 'utf8')).toBe(snippetFile('Load JSON', 'Fetches a URL', 'ts', 'await fetch(url)'));

  await window.getByTestId('snippets-search').fill('adds');
  await expect(window.getByTestId('snippet-item')).toHaveCount(1);
  await expect(snippetItem(window, 'sum.md')).toBeVisible();
  expect(launched.errors).toEqual([]);
});

test('should delete a snippet only once the user agrees', async () => {
  const { profile, snippets } = setup('', { 'sum.md': snippetFile('Sum', '', 'ts', 'a + b') });
  launched = await launchApp({ userDataDirectory: profile });
  const { app, window } = launched;
  await openSnippetsPanel(window);

  await answerMessageBox(app, 1);
  await snippetItem(window, 'sum.md').getByTestId('snippet-delete').click();
  await window.waitForTimeout(300);
  expect(existsSync(path.join(snippets, 'sum.md'))).toBe(true);

  await answerMessageBox(app, 0);
  await snippetItem(window, 'sum.md').getByTestId('snippet-delete').click();
  await expect(snippetItem(window, 'sum.md')).toHaveCount(0);
  expect(existsSync(path.join(snippets, 'sum.md'))).toBe(false);
  await expect(window.getByTestId('snippets-panel')).toContainText('No snippets yet');
  expect(launched.errors).toEqual([]);
});

// The folder is watched, can be any folder, and snippets travel as one file.

test('should follow snippets that another program writes, changes and deletes in the folder', async () => {
  const { profile, snippets } = setup('');
  launched = await launchApp({ userDataDirectory: profile });
  const { window } = launched;
  await openSnippetsPanel(window);
  await expect(window.getByTestId('snippets-panel')).toContainText('No snippets yet');

  const file = path.join(snippets, 'from-git.md');
  writeFileSync(file, snippetFile('From Git', 'Pulled in', 'ts', '1 + 1'));
  await expect(snippetItem(window, 'from-git.md')).toContainText('Pulled in');
  writeFileSync(file, snippetFile('From Git', 'Changed upstream', 'ts', '1 + 1'));
  await expect(snippetItem(window, 'from-git.md')).toContainText('Changed upstream');
  rmSync(file);
  await expect(snippetItem(window, 'from-git.md')).toHaveCount(0);
  expect(launched.errors).toEqual([]);
});

test('should keep snippets in a folder chosen in the settings', async () => {
  const { profile, project } = setup('const shared = true', { 'sum.md': snippetFile('Sum', '', 'ts', 'a + b') });
  const synced = path.join(project, 'synced-snippets');
  mkdirSync(synced);
  writeFileSync(path.join(synced, 'remote.md'), snippetFile('Remote', 'From another machine', 'ts', 'remote()'));
  launched = await launchApp({ userDataDirectory: profile });
  const { app, window } = launched;
  await openSnippetsPanel(window);
  await expect(snippetItem(window, 'sum.md')).toBeVisible();

  await app.evaluate(({ dialog }, chosen) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [chosen] });
  }, synced);
  await clickMenuItem(app, 'open-settings');
  await window.getByTestId('snippets-folder-choose').click();
  await expect(window.getByTestId('snippets-folder')).toHaveText(synced);
  await window.keyboard.press('Escape');
  await expect(snippetItem(window, 'remote.md')).toContainText('From another machine');
  await expect(snippetItem(window, 'sum.md')).toHaveCount(0);

  await editorLines(window).click();
  await window.keyboard.press('ControlOrMeta+A');
  await window.getByTestId('snippet-new').click();
  await window.getByTestId('snippet-name').fill('Shared');
  await window.getByTestId('snippet-save').click();
  await expect(snippetItem(window, 'shared.md')).toBeVisible();
  expect(existsSync(path.join(synced, 'shared.md'))).toBe(true);
  const saved = JSON.parse(readFileSync(path.join(profile, 'settings.json'), 'utf8')) as Record<string, unknown>;
  expect(saved.snippetsFolder).toBe(synced);

  await clickMenuItem(app, 'open-settings');
  await window.getByTestId('snippets-folder-reset').click();
  await window.keyboard.press('Escape');
  await expect(snippetItem(window, 'sum.md')).toBeVisible();
  await expect(snippetItem(window, 'shared.md')).toHaveCount(0);
  expect(launched.errors).toEqual([]);
});

test('should export every snippet to one file and import it back, asking about taken names', async ({}, testInfo) => {
  const sum = snippetFile('Sum', 'Adds two numbers', 'ts', 'a + b');
  const greet = snippetFile('Greet', '', 'js', 'console.log("hi")');
  const { profile, project, snippets } = setup('', { 'sum.md': sum, 'greet.md': greet });
  launched = await launchApp({ userDataDirectory: profile });
  const { app, window } = launched;
  await openSnippetsPanel(window);
  await expect(window.getByTestId('snippet-item')).toHaveCount(2);

  const exported = path.join(project, 'all-snippets.md');
  await app.evaluate(({ dialog }, chosen) => {
    dialog.showSaveDialog = async () => ({ canceled: false, filePath: chosen });
  }, exported);
  await window.getByTestId('snippets-export').click();
  await expect(window.getByTestId('snippets-status')).toHaveText(`Exported 2 snippets to ${exported}.`);
  expect(readFileSync(exported, 'utf8')).toBe(`${greet}\n${sum}`);

  // Another machine's export: Greet as here, Sum changed, Fetch new.
  const incoming = path.join(project, 'from-elsewhere.md');
  writeFileSync(incoming, [greet, snippetFile('Sum', 'Adds them the other way', 'ts', 'b + a'), snippetFile('Fetch', '', 'ts', 'await fetch(url)')].join('\n'));
  await app.evaluate(({ dialog }, chosen) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [chosen] });
    dialog.showMessageBox = async () => ({ response: 0, checkboxChecked: false });
  }, incoming);
  await window.getByTestId('snippets-import').click();
  await expect(window.getByTestId('snippets-status')).toHaveText('Imported 2 snippets. Skipped 1: here already, or kept as they were.');
  await expect(window.getByTestId('snippet-item')).toHaveCount(4);
  await expect(snippetItem(window, 'sum-2.md')).toContainText('Sum (2)');
  expect(readFileSync(path.join(snippets, 'sum.md'), 'utf8')).toBe(sum);
  await testInfo.attach('imported', { body: await window.screenshot(), contentType: 'image/png' });
  expect(launched.errors).toEqual([]);
});
