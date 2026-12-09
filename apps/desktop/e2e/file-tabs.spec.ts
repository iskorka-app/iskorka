import { expect, test } from '@playwright/test';
import type { ElectronApplication, Page } from '@playwright/test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { clickMenuItem, launchApp } from './app.ts';
import type { LaunchedApp } from './app.ts';

// File tabs: a tab bound to a file on disk. The Open and Save dialogs are
// answered in main, so no dialog shows on the screen.

let launched: LaunchedApp | undefined;
let root: string | undefined;

test.afterEach(async () => {
  await launched?.close();
  launched = undefined;
  if (root) rmSync(root, { recursive: true, force: true });
  root = undefined;
});

/** A profile and a project folder with a script that imports a file next to it. */
function setup(): { profile: string; project: string; script: string } {
  root = mkdtempSync(path.join(os.tmpdir(), 'iskorka-e2e-files-'));
  const profile = path.join(root, 'profile');
  const project = path.join(root, 'project');
  mkdirSync(profile);
  mkdirSync(project);
  writeFileSync(path.join(project, 'answer.ts'), 'export const answer = 42');
  const script = path.join(project, 'main.ts');
  writeFileSync(script, "import { answer } from './answer.ts'\nanswer * 2");
  return { profile, project, script };
}

const outputLine = (window: Page, line: number) => window.locator(`[data-testid="output-line"][data-line="${line}"]`);
const activeTab = (window: Page) => window.locator('[data-testid="draft-tab"][data-active="true"]');

async function answerOpenDialog(app: ElectronApplication, files: string[]): Promise<void> {
  await app.evaluate(({ dialog }, chosen) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: chosen });
  }, files);
}

async function answerSaveDialog(app: ElectronApplication, file: string): Promise<void> {
  await app.evaluate(({ dialog }, chosen) => {
    dialog.showSaveDialog = async () => ({ canceled: false, filePath: chosen });
  }, file);
}

async function typeAtEnd(window: Page, text: string): Promise<void> {
  await window.getByTestId('code-editor').locator('.view-lines').click();
  await window.keyboard.press(process.platform === 'darwin' ? 'Meta+ArrowDown' : 'Control+End');
  await window.keyboard.type(text);
}

test('should open a file, run it in its folder and save edits back to it', async ({}, testInfo) => {
  const { profile, script } = setup();
  launched = await launchApp({ userDataDirectory: profile });
  const { app, window } = launched;
  await answerOpenDialog(app, [script]);
  await clickMenuItem(app, 'open-file');

  await expect(activeTab(window).getByTestId('draft-title')).toHaveText('main.ts');
  // The relative import resolves next to the file: the tab runs in its folder.
  await expect(outputLine(window, 2)).toHaveText('84');
  await expect(activeTab(window)).toHaveAttribute('data-unsaved', 'false');

  await typeAtEnd(window, ' + 1');
  await expect(outputLine(window, 2)).toHaveText('85');
  await expect(activeTab(window)).toHaveAttribute('data-unsaved', 'true');
  await testInfo.attach('unsaved', { body: await window.screenshot(), contentType: 'image/png' });
  await clickMenuItem(app, 'save');
  await expect(activeTab(window)).toHaveAttribute('data-unsaved', 'false');
  expect(readFileSync(script, 'utf8')).toBe("import { answer } from './answer.ts'\nanswer * 2 + 1");
  expect(launched.errors).toEqual([]);
});

test('should focus the tab of a file that is open already', async () => {
  const { profile, script } = setup();
  launched = await launchApp({ userDataDirectory: profile });
  const { app, window } = launched;
  await answerOpenDialog(app, [script]);
  await clickMenuItem(app, 'open-file');
  await expect(window.getByTestId('draft-tab')).toHaveCount(2);
  await window.getByTestId('draft-title').first().click();
  await clickMenuItem(app, 'open-file');
  await expect(window.getByTestId('draft-tab')).toHaveCount(2);
  await expect(activeTab(window).getByTestId('draft-title')).toHaveText('main.ts');
});

test('should save a draft as a file and bring the tab back from the file after a restart', async () => {
  const { profile, project } = setup();
  launched = await launchApp({ userDataDirectory: profile });
  const { app, window } = launched;
  await typeAtEnd(window, '40 + 2');
  await expect(outputLine(window, 1)).toHaveText('42');
  const saved = path.join(project, 'from-draft.ts');
  await answerSaveDialog(app, saved);
  await clickMenuItem(app, 'save');

  await expect(activeTab(window).getByTestId('draft-title')).toHaveText('from-draft.ts');
  expect(readFileSync(saved, 'utf8')).toBe('40 + 2');
  // Saved, the tab runs in the file's folder: a file next to it can be imported.
  await typeAtEnd(window, "\nimport { answer } from './answer.ts'\nanswer + 1");
  await expect(outputLine(window, 3)).toHaveText('43');
  // The file holds the code from now on; the next start reads it from there.
  writeFileSync(saved, 'answer * 3');
  await launched.close();

  launched = await launchApp({ userDataDirectory: profile });
  const restarted = launched.window;
  await expect(activeTab(restarted).getByTestId('draft-title')).toHaveText('from-draft.ts');
  await expect(restarted.getByTestId('code-editor').locator('.view-lines')).toContainText('answer * 3');
});

test('should save a TypeScript draft as JavaScript and check it as JavaScript', async () => {
  const { profile, project } = setup();
  launched = await launchApp({ userDataDirectory: profile });
  const { app, window } = launched;
  // Untyped parameters are an error for strict TypeScript, fine in JavaScript.
  await typeAtEnd(window, 'const twice = (x) => x * 2\ntwice(4)');
  await expect(outputLine(window, 2)).toHaveText('8');
  await expect(window.getByTestId('code-editor').locator('.squiggly-error')).toHaveCount(1, { timeout: 15_000 });
  await answerSaveDialog(app, path.join(project, 'plain.js'));
  await clickMenuItem(app, 'save-as');
  await expect(activeTab(window).getByTestId('draft-title')).toHaveText('plain.js');
  await expect(window.getByTestId('code-editor').locator('.squiggly-error')).toHaveCount(0, { timeout: 15_000 });
  await expect(outputLine(window, 2)).toHaveText('8');
});

// Unsaved edits on close and quit. The question is answered in main, as the dialogs are.
async function answerUnsavedQuestion(app: ElectronApplication, choice: 'save' | 'discard' | 'cancel'): Promise<void> {
  const response = { save: 0, discard: 1, cancel: 2 }[choice];
  await app.evaluate(({ dialog }, answer) => {
    dialog.showMessageBox = async () => ({ response: answer, checkboxChecked: false });
  }, response);
}

async function openEdited(app: ElectronApplication, window: Page, script: string, edit: string): Promise<void> {
  await answerOpenDialog(app, [script]);
  await clickMenuItem(app, 'open-file');
  await expect(activeTab(window).getByTestId('draft-title')).toHaveText(path.basename(script));
  await typeAtEnd(window, edit);
  await expect(activeTab(window)).toHaveAttribute('data-unsaved', 'true');
}

test('should ask before closing a tab with unsaved edits and do what the answer says', async () => {
  const { profile, script } = setup();
  const original = readFileSync(script, 'utf8');
  launched = await launchApp({ userDataDirectory: profile });
  const { app, window } = launched;
  await openEdited(app, window, script, ' + 1');

  await answerUnsavedQuestion(app, 'cancel');
  await activeTab(window).getByTestId('close-draft').click();
  await window.waitForTimeout(300);
  await expect(window.getByTestId('draft-tab')).toHaveCount(2);
  await expect(activeTab(window)).toHaveAttribute('data-unsaved', 'true');

  await answerUnsavedQuestion(app, 'discard');
  await activeTab(window).getByTestId('close-draft').click();
  await expect(window.getByTestId('draft-tab')).toHaveCount(1);
  expect(readFileSync(script, 'utf8')).toBe(original);

  await openEdited(app, window, script, ' + 2');
  await answerUnsavedQuestion(app, 'save');
  await clickMenuItem(app, 'close-draft');
  await expect(window.getByTestId('draft-tab')).toHaveCount(1);
  expect(readFileSync(script, 'utf8')).toBe(`${original} + 2`);
  expect(launched.errors).toEqual([]);
});

test('should keep the window on Cancel and save on quit when asked to', async () => {
  const { profile, script } = setup();
  launched = await launchApp({ userDataDirectory: profile });
  const { app, window } = launched;
  await openEdited(app, window, script, ' + 3');

  await answerUnsavedQuestion(app, 'cancel');
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.close());
  await window.waitForTimeout(500);
  expect(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)).toBe(1);
  expect(readFileSync(script, 'utf8')).not.toContain('+ 3');

  await answerUnsavedQuestion(app, 'save');
  const exited = new Promise((resolve) => app.process().once('exit', resolve));
  await app.evaluate(({ app: electronApp }) => electronApp.quit());
  await exited;
  expect(readFileSync(script, 'utf8')).toContain('answer * 2 + 3');
});

// Changes made outside the app.
test('should take a change from outside into a tab without unsaved edits, keeping lines with logpoints', async () => {
  const { profile, script } = setup();
  writeFileSync(script, 'const a = 1\nconst b = 2\na + b');
  launched = await launchApp({ userDataDirectory: profile });
  const { app, window } = launched;
  await answerOpenDialog(app, [script]);
  await clickMenuItem(app, 'open-file');
  await expect(outputLine(window, 3)).toHaveText('3');
  // Logpoints on line 1, whose text stays, and line 2, whose text changes.
  await window.getByTestId('code-editor').locator('.view-lines').click();
  await window.keyboard.press(process.platform === 'darwin' ? 'Meta+ArrowUp' : 'Control+Home');
  await clickMenuItem(app, 'toggle-logpoint');
  // The menu command comes over IPC, the key over CDP: the key must not overtake the command.
  await expect(window.getByTestId('code-editor').locator('.logpoint-glyph')).toHaveCount(1);
  await window.keyboard.press('ArrowDown');
  await clickMenuItem(app, 'toggle-logpoint');
  await expect(window.getByTestId('code-editor').locator('.logpoint-glyph')).toHaveCount(2);

  writeFileSync(script, 'const a = 1\nconst b = 20\na + b');
  await expect(outputLine(window, 3)).toHaveText('21');
  await expect(window.getByTestId('code-editor').locator('.view-lines')).toContainText('const b = 20');
  await expect(activeTab(window)).toHaveAttribute('data-unsaved', 'false');
  await expect(window.getByTestId('file-changed-banner')).toHaveCount(0);
  await expect(window.getByTestId('code-editor').locator('.logpoint-glyph')).toHaveCount(1);
  expect(launched.errors).toEqual([]);
});

test('should ask which version stays when the file changes under unsaved edits', async () => {
  const { profile, script } = setup();
  launched = await launchApp({ userDataDirectory: profile });
  const { app, window } = launched;
  await openEdited(app, window, script, ' + 5');

  writeFileSync(script, '100');
  await expect(window.getByTestId('file-changed-banner')).toContainText('main.ts changed on disk');
  await window.getByTestId('file-keep-mine').click();
  await expect(window.getByTestId('file-changed-banner')).toHaveCount(0);
  await expect(window.getByTestId('code-editor').locator('.view-lines')).toContainText('answer * 2 + 5');
  await expect(activeTab(window)).toHaveAttribute('data-unsaved', 'true');

  writeFileSync(script, '200');
  await window.getByTestId('file-load-disk').click();
  await expect(outputLine(window, 1)).toHaveText('200');
  await expect(activeTab(window)).toHaveAttribute('data-unsaved', 'false');
  // The app's own save is not a change from outside.
  await typeAtEnd(window, ' + 1');
  await clickMenuItem(app, 'save');
  await expect(activeTab(window)).toHaveAttribute('data-unsaved', 'false');
  await window.waitForTimeout(500);
  await expect(window.getByTestId('file-changed-banner')).toHaveCount(0);
  expect(launched.errors).toEqual([]);
});

test('should turn the tab of a deleted file into a draft that keeps the code', async () => {
  const { profile, script } = setup();
  launched = await launchApp({ userDataDirectory: profile });
  const { app, window } = launched;
  await openEdited(app, window, script, ' + 7');
  rmSync(script);
  await expect(activeTab(window)).toHaveAttribute('data-unsaved', 'false');
  await expect(activeTab(window).getByTestId('draft-title')).toHaveText('main.ts');
  await expect(window.getByTestId('code-editor').locator('.view-lines')).toContainText('answer * 2 + 7');
  // A draft now: Save asks where to put it.
  await answerSaveDialog(app, script);
  await clickMenuItem(app, 'save');
  await expect.poll(() => (existsSync(script) ? readFileSync(script, 'utf8') : '')).toContain('answer * 2 + 7');
});

// The working folder of a file and recent files.
test('should offer to move the draft folder next to the file on Save As', async () => {
  const { profile, project } = setup();
  writeFileSync(path.join(profile, 'drafts.json'), JSON.stringify({ open: [{ id: 'draft', code: '1 + 1' }], activeId: 'draft', closed: [] }));
  const draftFolder = path.join(profile, 'drafts', 'draft');
  mkdirSync(draftFolder, { recursive: true });
  writeFileSync(path.join(draftFolder, 'notes.txt'), 'written by the draft');
  writeFileSync(path.join(project, 'answer.txt'), 'already here');
  writeFileSync(path.join(draftFolder, 'answer.txt'), 'not moved over the existing one');
  launched = await launchApp({ userDataDirectory: profile });
  const { app, window } = launched;
  await expect(outputLine(window, 1)).toHaveText('2');

  // The question after Save As: Move (the first button).
  await app.evaluate(({ dialog }) => {
    dialog.showMessageBox = async () => ({ response: 0, checkboxChecked: false });
  });
  await answerSaveDialog(app, path.join(project, 'kept.ts'));
  await clickMenuItem(app, 'save');
  await expect.poll(() => existsSync(path.join(project, 'notes.txt'))).toBe(true);
  expect(existsSync(path.join(draftFolder, 'notes.txt'))).toBe(false);
  expect(readFileSync(path.join(project, 'answer.txt'), 'utf8')).toBe('already here');
  expect(readFileSync(path.join(draftFolder, 'answer.txt'), 'utf8')).toBe('not moved over the existing one');
  expect(launched.errors).toEqual([]);
});

test('should list recent files and open one from the panel and the menu', async () => {
  const { profile, script } = setup();
  launched = await launchApp({ userDataDirectory: profile });
  const { app, window } = launched;
  await answerOpenDialog(app, [script]);
  await clickMenuItem(app, 'open-file');
  await expect(activeTab(window).getByTestId('draft-title')).toHaveText('main.ts');
  await activeTab(window).getByTestId('close-draft').click();
  await expect(window.getByTestId('draft-tab')).toHaveCount(1);

  await window.getByTestId('activity-drafts').click();
  await expect(window.getByTestId('recent-file')).toHaveCount(1);
  await window.getByTestId('recent-file').getByRole('button').click();
  await expect(activeTab(window).getByTestId('draft-title')).toHaveText('main.ts');
  // Open in a tab, so no longer among the recent ones in the panel.
  await expect(window.getByTestId('recent-file')).toHaveCount(0);

  await activeTab(window).getByTestId('close-draft').click();
  await clickMenuItem(app, 'open-recent-0');
  await expect(activeTab(window).getByTestId('draft-title')).toHaveText('main.ts');
  await clickMenuItem(app, 'clear-recent-files');
  await activeTab(window).getByTestId('close-draft').click();
  await expect(window.getByTestId('recent-file')).toHaveCount(0);
  expect(launched.errors).toEqual([]);
});
