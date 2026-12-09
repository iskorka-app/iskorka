import { expect, test } from '@playwright/test';
import type { ElectronApplication, Page } from '@playwright/test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { clickMenuItem, launchApp } from './app.ts';
import type { LaunchedApp } from './app.ts';

let launched: LaunchedApp | undefined;
const temporary: string[] = [];

test.afterEach(async () => {
  await launched?.close();
  launched = undefined;
  for (const folder of temporary.splice(0)) rmSync(folder, { recursive: true, force: true });
});

function writeFile(file: string, content: string): void {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, content);
}

/** A CommonJS stand-in for react that only says its version. */
function fakeReact(nodeModules: string, version: string): void {
  writeFile(path.join(nodeModules, 'react', 'package.json'), JSON.stringify({ name: 'react', version, main: 'index.js' }));
  writeFile(path.join(nodeModules, 'react', 'index.js'), `exports.version = '${version}';\n`);
}

const CODE = [
  "import { answer } from './data.ts'",
  "import { readFileSync } from 'node:fs'",
  "import { version } from 'react'",
  'answer',
  "readFileSync('./a.txt', 'utf8')",
  'version',
].join('\n');

/** A project folder with its own react@18, and a profile whose package store has react@19. */
function seed(): { profile: string; project: string } {
  const profile = mkdtempSync(path.join(os.tmpdir(), 'iskorka-e2e-folder-profile-'));
  const project = mkdtempSync(path.join(os.tmpdir(), 'iskorka-e2e-folder-project-'));
  temporary.push(profile, project);
  writeFile(path.join(profile, 'drafts.json'), JSON.stringify({ open: [{ id: 'draft', code: CODE }], activeId: 'draft', closed: [] }));
  fakeReact(path.join(profile, 'package-store', 'node_modules'), '19.3.0');
  writeFile(path.join(project, 'data.ts'), 'export const answer: number = 42\n');
  writeFile(path.join(project, 'a.txt'), 'hello from the project');
  fakeReact(path.join(project, 'node_modules'), '18.3.1');
  return { profile, project };
}

/** The native folder picker cannot be driven by a test; answer it with this folder. */
async function answerFolderPicker(app: ElectronApplication, folder: string): Promise<void> {
  await app.evaluate(({ dialog }, chosen) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [chosen] });
  }, folder);
}

const outputLine = (window: Page, line: number) => window.locator(`[data-testid="output-line"][data-line="${line}"]`);

function storedFolder(profile: string): string | undefined {
  const file = path.join(profile, 'drafts.json');
  if (!existsSync(file)) return undefined;
  return (JSON.parse(readFileSync(file, 'utf8')) as { open: Array<{ workingDirectory?: string }> }).open[0]?.workingDirectory;
}

test('should run a draft in a chosen folder with its files and its own packages, and remember it', async ({}, testInfo) => {
  const { profile, project } = seed();
  launched = await launchApp({ userDataDirectory: profile });
  const { app, window } = launched;
  // In its own folder the draft cannot find ./data.ts.
  await expect(window.getByTestId('run-button')).toHaveAttribute('data-status', 'failed');
  await window.getByTestId('activity-drafts').click();
  await expect(window.getByTestId('draft-folder')).toHaveText('Draft folder');

  await answerFolderPicker(app, project);
  await clickMenuItem(app, 'choose-working-folder');
  await expect(outputLine(window, 4)).toHaveText('42');
  await expect(outputLine(window, 5)).toHaveText('hello from the project');
  // The project's react@18 wins over the package store's react@19.
  await expect(outputLine(window, 6)).toHaveText('18.3.1');
  await expect(window.getByTestId('draft-folder')).toHaveText(path.basename(project));
  await testInfo.attach('working folder', { body: await window.screenshot(), contentType: 'image/png' });
  await expect.poll(() => storedFolder(profile)).toBe(project);
  expect(launched.errors).toEqual([]);
  await launched.close();

  launched = await launchApp({ userDataDirectory: profile });
  await expect(outputLine(launched.window, 6)).toHaveText('18.3.1');
  expect(launched.errors).toEqual([]);
});

test('should go back to the draft folder in one click', async () => {
  const { profile, project } = seed();
  launched = await launchApp({ userDataDirectory: profile });
  const { app, window } = launched;
  await answerFolderPicker(app, project);
  await window.getByTestId('activity-drafts').click();
  await window.getByTestId('draft-folder-choose').click();
  await expect(outputLine(window, 6)).toHaveText('18.3.1');

  await window.getByTestId('draft-folder-reset').click();
  await expect(window.getByTestId('draft-folder')).toHaveText('Draft folder');
  await expect(window.getByTestId('run-button')).toHaveAttribute('data-status', 'failed');
  await expect.poll(() => storedFolder(profile)).toBeUndefined();
});
