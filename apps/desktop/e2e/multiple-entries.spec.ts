import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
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

/** Starts the app with these settings already saved, as after an earlier session. */
async function launchWithSettings(settings: Record<string, unknown>): Promise<LaunchedApp> {
  profile = mkdtempSync(path.join(os.tmpdir(), 'iskorka-e2e-entries-'));
  writeFileSync(path.join(profile, 'settings.json'), JSON.stringify(settings));
  launched = await launchApp({ userDataDirectory: profile });
  return launched;
}

const outputLine = (window: Page, line: number) => window.locator(`[data-testid="output-line"][data-line="${line}"]`);

async function typeCode(window: Page, lines: string[]): Promise<void> {
  await window.getByTestId('code-editor').locator('.view-lines').click();
  for (const [index, line] of lines.entries()) {
    if (index > 0) await window.keyboard.press('Enter');
    await window.keyboard.press('Home');
    await window.keyboard.type(line);
  }
}

/** The first row the editor draws for the line that starts with `text`. */
const codeRow = (window: Page, text: string) => {
  const start = text.replaceAll(' ', ' ').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return window.getByTestId('code-editor').locator('.view-line').filter({ hasText: new RegExp(`^${start}`) }).first();
};

async function topOf(locator: ReturnType<Page['locator']>): Promise<number> {
  const box = await locator.boundingBox();
  if (!box) throw new Error('not on screen');
  return box.y;
}

test('should show every value of a line that ran several times', async () => {
  launched = await launchApp();
  const { window, errors } = launched;
  await typeCode(window, ['[1, 2, 3].map(x => x * 2 /*?*/)']);
  await expect(outputLine(window, 1)).toContainText('2  4  6');
  await expect(outputLine(window, 1).getByTestId('more-entries')).toHaveCount(0);
  expect(errors).toEqual([]);
});

for (const wordWrap of [true, false]) {
  test(`should fold entries that do not fit into +N and unfold them in place (wrap ${wordWrap ? 'on' : 'off'})`, async ({}, testInfo) => {
    const { window, errors } = await launchWithSettings({ wordWrap });
    await typeCode(window, ["for (let i = 0; i < 25; i++) 'item ' + i //?", '', "'after'"]);
    await expect(outputLine(window, 3)).toHaveText('after');

    const more = outputLine(window, 1).getByTestId('more-entries');
    await expect(more).toHaveText(/^\+\d+$/);
    const hidden = Number((await more.textContent())?.slice(1));
    expect(hidden).toBeGreaterThan(0);
    await expect(outputLine(window, 1)).toContainText('item 0  item 1');
    await testInfo.attach('folded', { body: await window.screenshot(), contentType: 'image/png' });

    await more.click();
    const entries = outputLine(window, 1).getByTestId('entry');
    await expect(entries).toHaveCount(25);
    await expect(entries.first()).toHaveText('item 0');
    await expect(entries.last()).toHaveText('item 24');
    // One under another, and the code below moved apart to keep its value opposite.
    expect(await topOf(entries.nth(1))).toBeGreaterThan(await topOf(entries.first()));
    await expect(more).toHaveText('Show less');
    await expect.poll(async () => Math.abs((await topOf(outputLine(window, 3))) - (await topOf(codeRow(window, "'after'"))))).toBeLessThanOrEqual(1);
    await testInfo.attach('unfolded', { body: await window.screenshot(), contentType: 'image/png' });

    await window.keyboard.press('Escape');
    await expect(entries).not.toHaveCount(25);
    await expect(more).toHaveText(/^\+\d+$/);
    await expect.poll(async () => Math.abs((await topOf(outputLine(window, 3))) - (await topOf(codeRow(window, "'after'"))))).toBeLessThanOrEqual(1);

    await more.click();
    await expect(entries).toHaveCount(25);
    await more.click();
    await expect(entries).not.toHaveCount(25);
    expect(errors).toEqual([]);
  });
}
