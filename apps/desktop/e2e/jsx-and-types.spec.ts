import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { cpSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';

import { launchApp } from './app.ts';
import type { LaunchedApp } from './app.ts';

let launched: LaunchedApp | undefined;
let profile: string | undefined;

test.afterEach(async () => {
  await launched?.close();
  launched = undefined;
  if (profile) rmSync(profile, { recursive: true, force: true });
  profile = undefined;
});

const packageDirectory = (name: string, from = import.meta.url): string =>
  realpathSync(path.dirname(createRequire(from).resolve(`${name}/package.json`)));

/** A profile with one draft and, if asked, real React in its package store (as if installed). */
function seedProfile(code: string, withReact = false): string {
  profile = mkdtempSync(path.join(os.tmpdir(), 'iskorka-e2e-jsx-'));
  writeFileSync(path.join(profile, 'drafts.json'), JSON.stringify({ open: [{ id: 'draft', code }], activeId: 'draft', closed: [] }));
  if (withReact) {
    const store = path.join(profile, 'package-store', 'node_modules');
    const reactDom = packageDirectory('react-dom');
    const packages: Array<[string, string]> = [
      ['react', packageDirectory('react')],
      ['react-dom', reactDom],
      ['scheduler', packageDirectory('scheduler', path.join(reactDom, 'package.json'))],
    ];
    for (const [name, directory] of packages) cpSync(directory, path.join(store, name), { recursive: true, dereference: true });
  }
  return profile;
}

const outputLine = (window: Page, line: number) => window.locator(`[data-testid="output-line"][data-line="${line}"]`);
const squiggles = (window: Page) => window.getByTestId('code-editor').locator('.squiggly-error');
// Monaco keeps line elements in no particular DOM order: find a line by its text.
const codeLine = (window: Page, text: string) => window.getByTestId('code-editor').locator('.view-line', { hasText: text });

/**
 * The message of the type error on a word, read from its hover as a reader
 * would: by resting the pointer on the underlined word. Not on the underline
 * itself: Monaco redraws its decorations (a run ends, diagnostics come again)
 * and replaces the underline's element, and a hover forced onto the old one
 * failed with "Element is not visible" (2 of 15 runs, 2026-11-25).
 */
async function typeErrorOn(window: Page, lineText: string, word: string): Promise<string> {
  await expect(squiggles(window).first()).toBeVisible({ timeout: 15_000 });
  // A diagnostic's hover ends its message with the TypeScript code, e.g. (2322).
  const hover = window.locator('.monaco-hover').filter({ hasText: /\(\d{4}\)/ });
  // An open hover does not refresh, so a retry moves away and rests on the word again.
  await expect(async () => {
    await window.mouse.move(0, 0);
    await codeLine(window, lineText).getByText(word).first().hover({ timeout: 2000 });
    await expect(hover.first()).toBeVisible({ timeout: 2000 });
  }).toPass({ timeout: 15_000 });
  return (await hover.first().textContent()) ?? '';
}

test('should run JSX in a Node tab with React from the package store', async () => {
  launched = await launchApp({ userDataDirectory: seedProfile("import { renderToString } from 'react-dom/server'\nrenderToString(<b>hi</b>)", true) });
  await expect(outputLine(launched.window, 2)).toHaveText('<b>hi</b>');
  expect(launched.errors).toEqual([]);
});

test('should underline a type error and still run the code', async () => {
  launched = await launchApp({ userDataDirectory: seedProfile("const label: number = 'text'\nlabel") });
  const { window } = launched;
  await expect(outputLine(window, 2)).toHaveText('text');
  await expect(window.getByTestId('run-button')).toHaveAttribute('data-status', 'completed');
  expect(await typeErrorOn(window, 'const label', 'label')).toContain("Type 'string' is not assignable to type 'number'");
});

test('should know the Node API in the editor', async () => {
  launched = await launchApp({ userDataDirectory: seedProfile('const version: number = process.version') });
  const { window } = launched;
  // The message names process.version's type, so the editor knows Node's globals.
  expect(await typeErrorOn(window, 'const version', 'version')).toContain("Type 'string' is not assignable to type 'number'");

  await window.getByTestId('code-editor').locator('.view-lines').click();
  await window.keyboard.press('ControlOrMeta+A');
  await window.keyboard.type('process.en');
  await expect(window.locator('.suggest-widget')).toContainText('env');
});
