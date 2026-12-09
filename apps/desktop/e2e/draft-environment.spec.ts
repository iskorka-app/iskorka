import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { chooseEnvironment, launchApp, openSettings } from './app.ts';
import type { LaunchedApp } from './app.ts';

let launched: LaunchedApp | undefined;
let profile: string | undefined;

test.afterEach(async () => {
  await launched?.close();
  launched = undefined;
  if (profile) rmSync(profile, { recursive: true, force: true });
  profile = undefined;
});

function seedProfile(code: string): string {
  profile = mkdtempSync(path.join(os.tmpdir(), 'iskorka-e2e-environment-'));
  writeFileSync(path.join(profile, 'drafts.json'), JSON.stringify({ open: [{ id: 'draft', code }], activeId: 'draft', closed: [] }));
  return profile;
}

const picker = (window: Page) => window.getByTestId('environment-picker');
const outputLine = (window: Page, line: number) => window.locator(`[data-testid="output-line"][data-line="${line}"]`);
const squiggles = (window: Page) => window.getByTestId('code-editor').locator('.squiggly-error');

/** Messages of the underlined type errors in line order, read with F8 (Go to next problem) like a user would. */
async function typeErrors(window: Page): Promise<string[]> {
  const count = await squiggles(window).count();
  await window.getByTestId('code-editor').locator('.view-lines').click();
  const messages: string[] = [];
  let previousTitle = '';
  for (let step = 0; step < count; step++) {
    await window.keyboard.press('F8');
    // The header counts the problems ("draft.tsx1 of 2 problems") and tells where F8 went.
    const title = window.locator('.peekview-title');
    await expect(title).not.toHaveText(previousTitle, { timeout: 2000 });
    previousTitle = (await title.textContent()) ?? '';
    const position = Number(/(\d+) of \d+ problem/.exec(previousTitle)?.[1]);
    messages[position - 1] = (await window.locator('.marker-widget .message').textContent()) ?? '';
  }
  await window.keyboard.press('Escape');
  return messages;
}

const NOT_A_NUMBER = "Type 'string' is not assignable to type 'number'";

/** Which errors say a string is not a number, for polling while the check catches up with a change. */
const notANumber = async (window: Page): Promise<boolean[]> =>
  typeErrors(window).then(
    (messages) => messages.map((message) => message.includes(NOT_A_NUMBER)),
    () => [],
  );

test('should know the DOM only where the draft has a page and Node only where it has Node', async () => {
  // Never called, so no run fails: only the editor's type check speaks.
  launched = await launchApp({ userDataDirectory: seedProfile('const title = (): number => document.title\nconst version = (): number => process.version') });
  const { window } = launched;
  await expect(picker(window)).toHaveAttribute('data-value', 'node');
  await expect(squiggles(window)).toHaveCount(2, { timeout: 15_000 });
  const inNode = await typeErrors(window);
  expect(inNode[0]).toContain("Cannot find name 'document'");
  expect(inNode[1]).toContain(NOT_A_NUMBER);

  // The underlines follow the environment without retyping the code.
  await chooseEnvironment(window, 'Browser');
  await expect.poll(() => notANumber(window), { timeout: 15_000 }).toEqual([true, false]);
  expect((await typeErrors(window))[1]).toContain("Cannot find name 'process'");

  await chooseEnvironment(window, 'Browser + Node');
  await expect.poll(() => notANumber(window), { timeout: 15_000 }).toEqual([true, true]);
  expect(launched.errors).toEqual([]);
});

test('should keep a draft environment after a restart and start new drafts in the one from settings', async () => {
  const directory = seedProfile('1 + 2');
  launched = await launchApp({ userDataDirectory: directory });
  const { window } = launched;
  await expect(outputLine(window, 1)).toHaveText('3');
  await chooseEnvironment(window, 'Browser + Node');
  const stored = () => (JSON.parse(readFileSync(path.join(directory, 'drafts.json'), 'utf8')) as { open: Array<{ environment?: string }> }).open[0]?.environment;
  await expect.poll(stored).toBe('browser-node');
  await expect(window.getByTestId('draft-title')).toHaveAttribute('title', /Browser \+ Node/);
  expect(launched.errors).toEqual([]);
  await launched.close();

  launched = await launchApp({ userDataDirectory: directory });
  const restarted = launched.window;
  await expect(picker(restarted)).toHaveAttribute('data-value', 'browser-node');

  await openSettings(launched.app, restarted, 'run');
  await expect(restarted.getByTestId('new-draft-environment')).toHaveAttribute('data-value', 'node');
  await chooseEnvironment(restarted, 'Browser', 'new-draft-environment');
  await restarted.keyboard.press('Escape');
  await restarted.getByTestId('new-draft').click();
  await expect(restarted.getByTestId('draft-tab')).toHaveCount(2);
  await expect(picker(restarted)).toHaveAttribute('data-value', 'browser');
  expect(launched.errors).toEqual([]);
});
