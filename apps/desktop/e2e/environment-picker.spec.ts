import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { launchApp, openSettings } from './app.ts';
import type { LaunchedApp } from './app.ts';

// The environment picker: a list of our own, where each option says in a
// line what sets it apart, grouped by language.

let launched: LaunchedApp | undefined;
let profile: string | undefined;

test.afterEach(async () => {
  await launched?.close();
  launched = undefined;
  if (profile) rmSync(profile, { recursive: true, force: true });
  profile = undefined;
});

function seedProfile(settings?: Record<string, unknown>): string {
  profile = mkdtempSync(path.join(os.tmpdir(), 'iskorka-e2e-environment-picker-'));
  writeFileSync(path.join(profile, 'drafts.json'), JSON.stringify({ open: [{ id: 'draft', code: '1 + 2' }], activeId: 'draft', closed: [] }));
  if (settings) writeFileSync(path.join(profile, 'settings.json'), JSON.stringify(settings));
  return profile;
}

const picker = (window: Page) => window.getByTestId('environment-picker');
const list = (window: Page) => window.getByTestId('environment-picker-list');
/** An option by its label, in its group where two groups have one (BEAM). */
const option = (window: Page, name: string, group?: string) => (group ? list(window).getByRole('group', { name: group }) : list(window)).getByRole('option', { name, exact: true });
const outputLine = (window: Page, line: number) => window.locator(`[data-testid="output-line"][data-line="${line}"]`);

const OPTIONS = [
  ['JavaScript / TypeScript', 'Node', "Node's API, no page"],
  ['JavaScript / TypeScript', 'Browser', 'A page under the output, no Node API'],
  ['JavaScript / TypeScript', 'Browser + Node', "A page under the output, with Node's API"],
  ['Elixir', 'BEAM', 'A VM per tab. Needs Elixir installed'],
  ['Gleam', 'JavaScript', 'Starts at once. Int is exact up to 2⁵³'],
  ['Gleam', 'BEAM', 'Needs Elixir installed. Int of any size, processes'],
] as const;

for (const theme of ['github-light', 'one-dark']) {
  test(`should list where a draft can run, a line on each option, and pick one with the mouse (${theme})`, async ({}, testInfo) => {
    launched = await launchApp({ userDataDirectory: seedProfile({ theme }) });
    const { window } = launched;
    await expect(outputLine(window, 1)).toHaveText('3');
    await expect(picker(window)).toHaveText('Node');

    await picker(window).click();
    await expect(picker(window)).toHaveAttribute('aria-expanded', 'true');
    await expect(list(window).getByRole('group')).toHaveCount(3);
    await expect(list(window).locator('.grouped-select-group')).toHaveText(['JavaScript / TypeScript', 'Elixir', 'Gleam']);
    for (const [group, name, description] of OPTIONS) await expect(option(window, name, group)).toHaveAccessibleDescription(description);
    await expect(option(window, 'Node')).toHaveAttribute('aria-selected', 'true');
    await testInfo.attach(`open list, ${theme}`, { body: await window.screenshot(), contentType: 'image/png' });

    await option(window, 'Browser + Node').click();
    await expect(list(window)).toHaveCount(0);
    await expect(picker(window)).toHaveText('Browser + Node');
    await expect(picker(window)).toHaveAttribute('data-value', 'browser-node');
    await expect(outputLine(window, 1)).toHaveText('3', { timeout: 15_000 });
    await testInfo.attach(`after picking Browser + Node, ${theme}`, { body: await window.screenshot(), contentType: 'image/png' });
    expect(launched.errors).toEqual([]);
  });
}

test('should close the list on a click elsewhere without changing anything', async () => {
  launched = await launchApp({ userDataDirectory: seedProfile() });
  const { window } = launched;
  await picker(window).click();
  await expect(list(window)).toBeVisible();
  await window.getByTestId('code-editor').locator('.view-lines').click();
  await expect(list(window)).toHaveCount(0);
  await expect(picker(window)).toHaveAttribute('data-value', 'node');

  // A second press on the button closes it too.
  await picker(window).click();
  await picker(window).click();
  await expect(list(window)).toHaveCount(0);
  expect(launched.errors).toEqual([]);
});

test('should pick with the keyboard alone once the button has focus', async () => {
  launched = await launchApp({ userDataDirectory: seedProfile() });
  const { window } = launched;
  await picker(window).click();
  await expect(list(window)).toBeFocused();
  await window.keyboard.press('End');
  await window.keyboard.press('ArrowUp');
  await window.keyboard.press('ArrowUp');
  await window.keyboard.press('Enter');
  await expect(picker(window)).toHaveText('Elixir');
  await expect(picker(window)).toBeFocused();

  // Arrows open the list again; typed letters find options as in a native select, from the one after the
  // picked one and round, a repeated letter stepping on: Gleam's BEAM, then Browser.
  await window.keyboard.press('ArrowDown');
  await expect(list(window)).toBeVisible();
  await window.keyboard.press('b');
  await expect(option(window, 'BEAM', 'Gleam')).toHaveAttribute('data-active', 'true');
  await window.keyboard.press('b');
  await expect(option(window, 'Browser')).toHaveAttribute('data-active', 'true');
  await window.keyboard.press('b');
  await expect(option(window, 'Browser + Node')).toHaveAttribute('data-active', 'true');
  await window.keyboard.press('ArrowUp');
  await window.keyboard.press(' ');
  await expect(picker(window)).toHaveAttribute('data-value', 'browser');

  // Esc closes the list and keeps what was picked.
  await window.keyboard.press('ArrowDown');
  await window.keyboard.press('Home');
  await window.keyboard.press('Escape');
  await expect(list(window)).toHaveCount(0);
  await expect(picker(window)).toHaveAttribute('data-value', 'browser');
  expect(launched.errors).toEqual([]);
});

test('should close only the list on Esc in the settings, then the settings', async ({}, testInfo) => {
  launched = await launchApp({ userDataDirectory: seedProfile() });
  const { app, window } = launched;
  await openSettings(app, window, 'run');
  const settingsPicker = window.getByTestId('new-draft-environment');
  await settingsPicker.click();
  await expect(window.getByTestId('new-draft-environment-list')).toBeVisible();
  await testInfo.attach('list in the settings', { body: await window.screenshot(), contentType: 'image/png' });

  await window.keyboard.press('Escape');
  await expect(window.getByTestId('new-draft-environment-list')).toHaveCount(0);
  await expect(window.getByTestId('settings')).toBeVisible();
  await expect(settingsPicker).toBeFocused();
  await window.keyboard.press('Escape');
  await expect(window.getByTestId('settings')).toBeHidden();
  expect(launched.errors).toEqual([]);
});
