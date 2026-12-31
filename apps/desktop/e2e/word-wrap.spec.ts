import { expect, test } from '@playwright/test';
import type { ElectronApplication, Page } from '@playwright/test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { clickMenuItem, launchApp, openSettings } from './app.ts';
import type { LaunchedApp } from './app.ts';
import { BUILD_TIMEOUT_MS, elixirInstalled, seedProfile } from './elixir.ts';

let launched: LaunchedApp | undefined;
let profile: string | undefined;

test.afterEach(async () => {
  await launched?.close();
  launched = undefined;
  // An Elixir tab's VM halts on its own once the app is gone; on Windows its folder stays locked until then.
  if (profile) rmSync(profile, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  profile = undefined;
});

/** Starts the app with these settings already saved, as after an earlier session. */
async function launchWithSettings(settings: Record<string, unknown>): Promise<LaunchedApp> {
  profile = mkdtempSync(path.join(os.tmpdir(), 'iskorka-e2e-wrap-'));
  writeFileSync(path.join(profile, 'settings.json'), JSON.stringify(settings));
  launched = await launchApp({ userDataDirectory: profile });
  return launched;
}

const LONG_LINE = `const words = '${'word '.repeat(60)}'`;

async function typeLongLine(window: Page): Promise<void> {
  await window.getByTestId('code-editor').locator('.view-lines').click();
  await window.keyboard.type(LONG_LINE);
}

/** Rows the editor draws for its code: one per line, more when a line wraps. */
const editorRows = (window: Page) => window.getByTestId('code-editor').locator('.view-lines .view-line');

function menuItemChecked(app: ElectronApplication): Promise<boolean | null> {
  return app.evaluate(({ Menu }) => Menu.getApplicationMenu()?.getMenuItemById('toggle-word-wrap')?.checked ?? null);
}

test('should wrap a long line of code by default, also for a profile saved before wrapping existed', async () => {
  const { app, window } = await launchWithSettings({ outputMode: 'panel' });
  await typeLongLine(window);
  await expect(editorRows(window)).not.toHaveCount(1);
  expect(await menuItemChecked(app)).toBe(true);
});

test('should turn wrapping off and on from View → Word Wrap, and the settings follow', async () => {
  launched = await launchApp();
  const { app, window } = launched;
  await typeLongLine(window);
  await expect(editorRows(window)).not.toHaveCount(1);

  await clickMenuItem(app, 'toggle-word-wrap');
  await expect(editorRows(window)).toHaveCount(1);
  expect(await menuItemChecked(app)).toBe(false);
  await openSettings(app, window, 'appearance');
  await expect(window.getByTestId('word-wrap')).not.toBeChecked();

  await window.getByTestId('word-wrap').check();
  await window.keyboard.press('Escape');
  await expect(editorRows(window)).not.toHaveCount(1);
  await expect.poll(() => menuItemChecked(app)).toBe(true);
  expect(launched.errors).toEqual([]);
});

test('should toggle wrapping with Alt+Z in the editor without typing into the code', async () => {
  launched = await launchApp();
  const { window } = launched;
  await typeLongLine(window);
  await expect(editorRows(window)).not.toHaveCount(1);

  await window.keyboard.press('Alt+KeyZ');
  await expect(editorRows(window)).toHaveCount(1);
  await window.keyboard.press('Alt+KeyZ');
  await expect(editorRows(window)).not.toHaveCount(1);
  await expect(window.getByTestId('code-editor').locator('.view-lines')).toHaveText(LONG_LINE.replaceAll(' ', '\u00a0'));
});

/** Types code line by line, each line from its start (the editor would indent after a brace). */
async function typeCode(window: Page, lines: string[]): Promise<void> {
  await window.getByTestId('code-editor').locator('.view-lines').click();
  for (const [index, line] of lines.entries()) {
    if (index > 0) await window.keyboard.press('Enter');
    await window.keyboard.press('Home');
    await window.keyboard.type(line);
  }
}

const outputLine = (window: Page, line: number) => window.locator(`[data-testid="output-line"][data-line="${line}"]`);
/** The first row the editor draws for the line that starts with `text`. */
const codeRow = (window: Page, text: string) => {
  const start = text.replaceAll(' ', '\u00a0').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return window.getByTestId('code-editor').locator('.view-line').filter({ hasText: new RegExp(`^${start}`) }).first();
};

async function topOf(locator: ReturnType<Page['locator']>): Promise<number> {
  const box = await locator.boundingBox();
  if (!box) throw new Error('not on screen');
  return box.y;
}

/** Like topOf, but NaN while the row is not drawn yet, so a poll tries again instead of failing. */
async function drawnTopOf(locator: ReturnType<Page['locator']>): Promise<number> {
  const box = await locator.boundingBox();
  return box ? box.y : Number.NaN;
}

async function heightOf(locator: ReturnType<Page['locator']>): Promise<number> {
  const box = await locator.boundingBox();
  if (!box) throw new Error('not on screen');
  return box.height;
}

/** Height of one row of code: any row the editor draws. It may be drawing them anew right now, so a miss is tried again. */
async function rowHeight(window: Page): Promise<number> {
  const row = window.getByTestId('code-editor').locator('.view-line').first();
  let height = 0;
  await expect.poll(async () => (height = (await row.boundingBox())?.height ?? 0)).toBeGreaterThan(0);
  return height;
}

test('should keep a value opposite its line when a line above it wraps', async () => {
  launched = await launchApp();
  const { window } = launched;
  await typeCode(window, [`const long = '${'word '.repeat(60)}'`, 'long.length']);
  await expect(outputLine(window, 2)).toHaveText('300');
  expect(Math.abs((await topOf(outputLine(window, 2))) - (await topOf(codeRow(window, 'long.length'))))).toBeLessThanOrEqual(1);
});

test('should wrap a long value over the lines below that have no output, without moving the code', async () => {
  launched = await launchApp();
  const { window } = launched;
  await typeCode(window, ["const text = 'x'.repeat(250)", 'text', '', '', '', '', '', '', '1 + 2']);
  await expect(outputLine(window, 9)).toHaveText('3');
  const row = await rowHeight(window);
  await expect(outputLine(window, 2)).toHaveText('x'.repeat(250));
  expect(await heightOf(outputLine(window, 2))).toBeGreaterThan(2 * row);
  // No gap: line 9 is seven rows under line 2, as without output.
  expect((await topOf(codeRow(window, '1 + 2'))) - (await topOf(codeRow(window, 'text')))).toBeCloseTo(7 * row, 0);
  expect(Math.abs((await topOf(outputLine(window, 9))) - (await topOf(codeRow(window, '1 + 2'))))).toBeLessThanOrEqual(1);
});

test('should open a gap in the code when a long value has no free lines under it', async () => {
  launched = await launchApp();
  const { window } = launched;
  await typeCode(window, ["'a'.repeat(400);", "'b'.repeat(400);", '1 + 2;']);
  await expect(outputLine(window, 3)).toHaveText('3');
  const row = await rowHeight(window);
  for (const [line, text] of [[1, "'a'"], [2, "'b'"], [3, '1 + 2']] as const) {
    await expect.poll(async () => Math.abs((await drawnTopOf(outputLine(window, line))) - (await drawnTopOf(codeRow(window, text))))).toBeLessThanOrEqual(1);
  }
  // The code moved apart to make room, and the values do not overlap.
  expect((await topOf(codeRow(window, "'b'"))) - (await topOf(codeRow(window, "'a'")))).toBeGreaterThan(2 * row);
  const first = await outputLine(window, 1).boundingBox();
  expect((first?.y ?? 0) + (first?.height ?? 0)).toBeLessThanOrEqual((await topOf(outputLine(window, 2))) + 1);
});

test('should wrap an error on its line', async () => {
  launched = await launchApp();
  const { window } = launched;
  await typeCode(window, [`throw new Error('${'broken '.repeat(40)}')`]);
  await expect(outputLine(window, 1).getByTestId('line-error')).toBeVisible();
  expect(await heightOf(outputLine(window, 1))).toBeGreaterThan(2 * (await heightOf(codeRow(window, 'throw'))));
});

test('should not pull the code up while a run goes, only after it ends', async () => {
  launched = await launchApp();
  const { window } = launched;
  await typeCode(window, ["const v = 'a'.repeat(400); v", 'await new Promise((resolve) => setTimeout(resolve, 3000)); 1 + 2']);
  await expect(outputLine(window, 2)).toHaveText('3', { timeout: 10_000 });
  const row = await rowHeight(window);
  const gapped = await topOf(codeRow(window, 'await'));

  // The value gets short at once; the gap stays until the run is over.
  await codeRow(window, 'const v').click();
  await window.keyboard.press('End');
  await window.keyboard.press('Home');
  await window.keyboard.press('Shift+End');
  await window.keyboard.type("const v = 'a'; v");
  await expect(outputLine(window, 1)).toHaveText('a');
  expect(await topOf(codeRow(window, 'await'))).toBeCloseTo(gapped, 0);
  await expect.poll(() => drawnTopOf(codeRow(window, 'await')), { timeout: 10_000 }).toBeLessThan(gapped - row);
});

const chronologicalEntries = (window: Page) => window.getByTestId('chronological-entry');

test('should wrap long values in the chronological output, each row as tall as its value', async () => {
  const { window } = await launchWithSettings({ outputOrder: 'chronological' });
  await typeCode(window, ["'x'.repeat(300)", '1 + 2']);
  await expect(chronologicalEntries(window)).toHaveCount(2);
  const row = await rowHeight(window);
  const [long, short] = [chronologicalEntries(window).first(), chronologicalEntries(window).last()];
  await expect(long).toContainText('x'.repeat(300));
  expect(await heightOf(long)).toBeGreaterThan(2 * row);
  const box = await long.boundingBox();
  expect(Math.abs((await topOf(short)) - ((box?.y ?? 0) + (box?.height ?? 0)))).toBeLessThanOrEqual(1);
});

test('should fold a value longer than 10 lines when the setting asks, and unfold it on click', async () => {
  const { window } = await launchWithSettings({ outputOrder: 'chronological', foldLongValues: true });
  await typeCode(window, ["'word '.repeat(400)", '1 + 2']);
  await expect(chronologicalEntries(window)).toHaveCount(2);
  const row = await rowHeight(window);
  const long = chronologicalEntries(window).first();
  const toggle = long.getByTestId('fold-toggle');
  await expect(toggle).toHaveText(/^\d+ more lines$/);
  // Ten rows of the value and the row of its button.
  expect(await heightOf(long)).toBeCloseTo(11 * row, -1);
  const more = Number((await toggle.textContent())?.split(' ')[0]);
  // The first row starts with the value's first word, not cut at the fold's edge.
  const value = long.getByTestId('chronological-value');
  expect(await value.evaluate((element) => {
    const range = document.createRange();
    range.setStart(element.firstChild?.firstChild ?? element, 0);
    range.setEnd(element.firstChild?.firstChild ?? element, 1);
    return range.getBoundingClientRect().left >= element.getBoundingClientRect().left - 0.5;
  })).toBe(true);

  await toggle.click();
  await expect(toggle).toHaveText('Show less');
  expect(await heightOf(long)).toBeCloseTo((10 + more + 1) * row, -1);
  await toggle.click();
  await expect(toggle).toHaveText(`${more} more lines`);
});

test('should keep the end of a stream of wrapped values in view', async () => {
  const { window } = await launchWithSettings({ outputOrder: 'chronological' });
  await typeCode(window, ["for (let i = 0; i < 300; i++) console.log(`line ${i} ` + 'y'.repeat((i % 5) * 40))"]);
  const last = chronologicalEntries(window).filter({ hasText: 'line 299 ' });
  await expect(last).toBeVisible({ timeout: 10_000 });
  const list = await window.getByTestId('chronological-output').boundingBox();
  const box = await last.boundingBox();
  expect((box?.y ?? 0) + (box?.height ?? 0)).toBeLessThanOrEqual((list?.y ?? 0) + (list?.height ?? 0) + 1);
});

test('should wrap a long value of an Elixir tab', async () => {
  test.skip(!elixirInstalled(), 'Elixir is not installed here');
  const seeded = seedProfile('String.duplicate("ab", 200)\n1 + 2', { environment: 'beam' });
  profile = seeded.root;
  launched = await launchApp({ userDataDirectory: seeded.profile });
  const { window } = launched;
  await expect(outputLine(window, 2)).toHaveText('3', { timeout: BUILD_TIMEOUT_MS });
  await expect(outputLine(window, 1)).toHaveText(`"${'ab'.repeat(200)}"`);
  expect(await heightOf(outputLine(window, 1))).toBeGreaterThan(2 * (await rowHeight(window)));
  for (const [line, text] of [[1, 'String'], [2, '1 + 2']] as const) {
    await expect.poll(async () => Math.abs((await drawnTopOf(outputLine(window, line))) - (await drawnTopOf(codeRow(window, text))))).toBeLessThanOrEqual(1);
  }
});

test('should keep the gaps with their tab when switching tabs', async () => {
  profile = mkdtempSync(path.join(os.tmpdir(), 'iskorka-e2e-wrap-'));
  const drafts = [
    { id: 'gapped', code: "'a'.repeat(400);\n'b'.repeat(400);\n1 + 2;" },
    { id: 'plain', code: '10 + 20;\n30 + 40;' },
  ];
  writeFileSync(path.join(profile, 'drafts.json'), JSON.stringify({ open: drafts, activeId: 'gapped', closed: [] }));
  launched = await launchApp({ userDataDirectory: profile });
  const { window } = launched;
  const aligned = async (line: number, text: string) =>
    expect.poll(async () => Math.abs((await drawnTopOf(outputLine(window, line))) - (await drawnTopOf(codeRow(window, text))))).toBeLessThanOrEqual(1);
  await expect(outputLine(window, 3)).toHaveText('3');
  const row = await rowHeight(window);
  await aligned(3, '1 + 2');

  // The other tab has no gaps of this one: its lines stand one row apart.
  await window.getByTestId('draft-tab').nth(1).click();
  await expect(outputLine(window, 2)).toHaveText('70');
  // Right after the switch the editor may still be drawing the other model's rows.
  await expect.poll(async () => (await drawnTopOf(codeRow(window, '30 + 40'))) - (await drawnTopOf(codeRow(window, '10 + 20')))).toBeCloseTo(row, 0);
  await aligned(2, '30 + 40');

  await window.getByTestId('draft-tab').nth(0).click();
  await expect(outputLine(window, 3)).toHaveText('3');
  await aligned(2, "'b'");
  await aligned(3, '1 + 2');
  await expect.poll(async () => (await drawnTopOf(codeRow(window, "'b'"))) - (await drawnTopOf(codeRow(window, "'a'")))).toBeGreaterThan(2 * row);
});
