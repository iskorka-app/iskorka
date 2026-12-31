import { expect, test } from '@playwright/test';
import type { Locator, Page } from '@playwright/test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { launchApp, openSettings } from './app.ts';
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
  profile = mkdtempSync(path.join(os.tmpdir(), 'iskorka-e2e-appearance-'));
  writeFileSync(path.join(profile, 'drafts.json'), JSON.stringify({ open: [{ id: 'sample', code }], activeId: 'sample', closed: [] }));
  return profile;
}

const viewLines = (window: Page) => window.getByTestId('code-editor').locator('.view-lines');
const outputLine = (window: Page, line: number) => window.locator(`[data-testid="output-line"][data-line="${line}"]`);
const style = (locator: Locator, property: 'fontFamily' | 'fontSize' | 'fontFeatureSettings') =>
  locator.evaluate((element, name) => getComputedStyle(element)[name], property);

test('should write code and output in JetBrains Mono and put the cursor right after the text', async () => {
  launched = await launchApp({ userDataDirectory: seedProfile('0123456789 => != ===') });
  const { window, errors } = launched;
  await expect(outputLine(window, 1)).toBeVisible();
  expect(await style(viewLines(window), 'fontFamily')).toContain('JetBrains Mono Variable');
  expect(await style(outputLine(window, 1), 'fontFamily')).toContain('JetBrains Mono Variable');
  await expect.poll(() => window.evaluate(() => document.fonts.check("14px 'JetBrains Mono Variable'"))).toBe(true);

  // Monaco places the cursor by the glyph widths it measured; measured on a
  // fallback font before the web font loaded, the cursor would miss the text end.
  await viewLines(window).click();
  await window.keyboard.press('End');
  const text = window.getByTestId('code-editor').locator('.view-line').first().locator('span').first();
  const cursor = window.getByTestId('code-editor').locator('.cursor').first();
  await expect
    .poll(async () => {
      const [textBox, cursorBox] = await Promise.all([text.boundingBox(), cursor.boundingBox()]);
      return textBox && cursorBox ? Math.abs(textBox.x + textBox.width - cursorBox.x) : Number.POSITIVE_INFINITY;
    })
    .toBeLessThan(1.5);
  expect(errors).toEqual([]);
});

const lineNumbers = (window: Page) => window.getByTestId('code-editor').locator('.line-numbers');

/** Where the gutter's pieces start, in pixels from the right edge of the activity bar. */
async function gutterOffsets(window: Page): Promise<{ code: number; number?: { left: number; right: number } }> {
  const bar = await window.locator('.activity-bar').boundingBox();
  const code = await window.getByTestId('code-editor').locator('.view-line > span > span').first().boundingBox();
  if (!bar || !code) throw new Error('the activity bar or the code is not on screen');
  const barRight = bar.x + bar.width;
  if ((await lineNumbers(window).count()) === 0) return { code: code.x - barRight };
  // The number column is wider than its digits, so measure the digits themselves.
  const digits = await lineNumbers(window)
    .filter({ hasText: /^1$/ })
    .evaluate((element) => {
      const range = document.createRange();
      range.selectNodeContents(element);
      const box = range.getBoundingClientRect();
      return { left: box.left, right: box.right };
    });
  return { code: code.x - barRight, number: { left: digits.left - barRight, right: digits.right - barRight } };
}

test('should start the code next to the activity bar, with line numbers off until turned on in settings', async ({}, testInfo) => {
  launched = await launchApp({ userDataDirectory: seedProfile("const total = 1 + 2\ntotal\n'text'") });
  const { app, window } = launched;
  await expect(outputLine(window, 2)).toHaveText('3');
  await expect(lineNumbers(window)).toHaveCount(0);
  // Only the logpoint column stands between the activity bar and the code.
  expect((await gutterOffsets(window)).code).toBeLessThanOrEqual(30);
  await testInfo.attach('without line numbers', { body: await window.screenshot(), contentType: 'image/png' });

  await openSettings(app, window, 'appearance');
  await expect(window.getByTestId('line-numbers')).not.toBeChecked();
  await window.getByTestId('line-numbers').check();
  await window.keyboard.press('Escape');
  await expect(lineNumbers(window)).toHaveCount(3);
  const offsets = await gutterOffsets(window);
  expect(offsets.number?.left).toBeLessThanOrEqual(32);
  expect(offsets.code - (offsets.number?.right ?? Number.POSITIVE_INFINITY)).toBeGreaterThanOrEqual(8);
  expect(offsets.code - (offsets.number?.right ?? 0)).toBeLessThanOrEqual(24);
  await testInfo.attach('with line numbers', { body: await window.screenshot(), contentType: 'image/png' });
  expect(launched.errors).toEqual([]);
});

test('should hide line numbers that a settings file kept from when they were on by default', async () => {
  const directory = seedProfile("const total = 1 + 2\ntotal\n'text'");
  // The settings of 2026-11-24, saved with every key: the user changed only the theme.
  const savedWithEveryKey = {
    theme: 'dracula',
    lightTheme: 'github-light',
    darkTheme: 'one-dark',
    outputMode: 'panel',
    outputOrder: 'by-line',
    showUndefined: false,
    outputHighlight: true,
    codeFont: 'jetbrains-mono',
    fontSize: 14,
    fontLigatures: true,
    lineNumbers: true,
    highlightActiveLine: true,
    loopGuardMode: 'time',
    loopGuardTimeMs: 1000,
    loopGuardIterations: 10000000,
    outputShare: 0.4,
  };
  writeFileSync(path.join(directory, 'settings.json'), JSON.stringify(savedWithEveryKey));
  launched = await launchApp({ userDataDirectory: directory });
  const { app, window } = launched;
  await expect(outputLine(window, 2)).toHaveText('3');
  await expect(lineNumbers(window)).toHaveCount(0);
  await openSettings(app, window, 'appearance');
  await expect(window.getByTestId('theme')).toHaveValue('dracula');
  await expect(window.getByTestId('line-numbers')).not.toBeChecked();
  expect(launched.errors).toEqual([]);
});

test('should apply font, size, ligatures, line numbers and the active line at once and keep them after a restart', async ({}, testInfo) => {
  const directory = seedProfile("const total = 1 + 2\ntotal\n'text'");
  launched = await launchApp({ userDataDirectory: directory });
  const { app, window } = launched;
  await expect(outputLine(window, 2)).toHaveText('3');
  await expect(lineNumbers(window)).toHaveCount(0);
  await viewLines(window).click();
  await expect(window.getByTestId('code-editor').locator('.view-overlays .current-line')).toHaveCount(1);
  // Computed styles write a switched-off feature as 0.
  expect(await style(viewLines(window), 'fontFeatureSettings')).toContain('"liga"');
  expect(await style(viewLines(window), 'fontFeatureSettings')).not.toContain('"liga" 0');

  await openSettings(app, window, 'appearance');
  await window.getByTestId('font-size').selectOption('18');
  await window.getByTestId('code-font').selectOption('system');
  await window.getByTestId('font-ligatures').uncheck();
  await window.getByTestId('line-numbers').check();
  await window.getByTestId('highlight-active-line').uncheck();
  await testInfo.attach('appearance section', { body: await window.screenshot(), contentType: 'image/png' });
  await window.keyboard.press('Escape');

  for (const target of [viewLines(window), outputLine(window, 2)]) {
    await expect.poll(() => style(target, 'fontSize')).toBe('18px');
    expect(await style(target, 'fontFamily')).not.toContain('JetBrains');
    expect(await style(target, 'fontFeatureSettings')).toContain('"liga" 0');
  }
  await expect(lineNumbers(window)).toHaveCount(3);
  await viewLines(window).click();
  // The margin keeps a bare .current-line for the line number; the highlight lives in the code overlays.
  await expect(window.getByTestId('code-editor').locator('.view-overlays .current-line')).toHaveCount(0);
  // The output stays opposite its lines at the new line height.
  const codeLine = await window.getByTestId('code-editor').locator('.view-line').nth(1).boundingBox();
  const valueLine = await outputLine(window, 2).boundingBox();
  expect(Math.abs((codeLine?.y ?? 0) - (valueLine?.y ?? Number.POSITIVE_INFINITY))).toBeLessThan(1.5);
  await testInfo.attach('changed', { body: await window.screenshot(), contentType: 'image/png' });
  expect(launched.errors).toEqual([]);
  await launched.close();

  launched = await launchApp({ userDataDirectory: directory });
  const restarted = launched.window;
  await expect(outputLine(restarted, 2)).toHaveText('3');
  expect(await style(viewLines(restarted), 'fontSize')).toBe('18px');
  await expect(lineNumbers(restarted)).toHaveCount(3);
  await openSettings(launched.app, restarted, 'appearance');
  await expect(restarted.getByTestId('font-size')).toHaveValue('18');
  await expect(restarted.getByTestId('code-font')).toHaveValue('system');
  await expect(restarted.getByTestId('font-ligatures')).not.toBeChecked();
  await expect(restarted.getByTestId('line-numbers')).toBeChecked();
  await expect(restarted.getByTestId('highlight-active-line')).not.toBeChecked();
  expect(launched.errors).toEqual([]);
});

const NESTED_BRACKETS = [
  { id: 'typescript', code: 'const a = [{ b: [(1 + 2) * 3] }]' },
  { id: 'elixir', code: 'a = [%{b: [{1, (2 + 3) * 4}]}]', environment: 'beam' },
  { id: 'gleam', code: 'let a = [#(1, [{ 2 + 3 }])]', environment: 'gleam-js' },
];

/** The colours the brackets of the shown code are drawn in. */
const bracketColours = (window: Page): Promise<string[]> =>
  viewLines(window).evaluate((lines) => {
    const colours = new Set<string>();
    const texts = document.createTreeWalker(lines, NodeFilter.SHOW_TEXT);
    while (texts.nextNode()) {
      const { textContent, parentElement } = texts.currentNode;
      if (parentElement && /[()[\]{}]/.test(textContent ?? '')) colours.add(getComputedStyle(parentElement).color);
    }
    return [...colours];
  });

test('should draw brackets in the colour of the code in every language once their colours are off, and keep that after a restart', async ({}, testInfo) => {
  const directory = seedProfile('');
  writeFileSync(path.join(directory, 'drafts.json'), JSON.stringify({ open: NESTED_BRACKETS, activeId: 'typescript', closed: [] }));
  writeFileSync(path.join(directory, 'settings.json'), JSON.stringify({ version: 2, theme: 'one-dark' }));
  launched = await launchApp({ userDataDirectory: directory });
  const { app, window } = launched;
  const showTab = async (page: Page, index: number): Promise<void> => {
    await page.getByTestId('draft-tab').nth(index).click();
    await expect(viewLines(page)).toContainText(NESTED_BRACKETS[index]?.code.split(' = ')[0] ?? '');
  };
  for (const index of NESTED_BRACKETS.keys()) {
    await showTab(window, index);
    await expect.poll(async () => (await bracketColours(window)).length, { message: NESTED_BRACKETS[index]?.id }).toBeGreaterThan(1);
  }

  await openSettings(app, window, 'appearance');
  await expect(window.getByTestId('bracket-colours')).toBeChecked();
  await window.getByTestId('bracket-colours').uncheck();
  await testInfo.attach('appearance section', { body: await window.screenshot(), contentType: 'image/png' });
  await window.keyboard.press('Escape');
  const plain = await window.getByTestId('code-editor').locator('.monaco-editor').first().evaluate((element) => getComputedStyle(element).color);
  for (const index of NESTED_BRACKETS.keys()) {
    await showTab(window, index);
    await expect.poll(() => bracketColours(window), { message: NESTED_BRACKETS[index]?.id }).toEqual([plain]);
  }
  expect(launched.errors).toEqual([]);
  await launched.close();

  launched = await launchApp({ userDataDirectory: directory });
  await expect.poll(() => bracketColours((launched as LaunchedApp).window)).toEqual([plain]);
  await openSettings(launched.app, launched.window, 'appearance');
  await expect(launched.window.getByTestId('bracket-colours')).not.toBeChecked();
  await launched.window.getByTestId('bracket-colours').check();
  await expect.poll(async () => (await bracketColours((launched as LaunchedApp).window)).length).toBeGreaterThan(1);
  expect(launched.errors).toEqual([]);
});

test('should move between settings sections with the arrow keys', async () => {
  launched = await launchApp();
  const { app, window } = launched;
  await openSettings(app, window, 'general');
  await expect(window.getByTestId('output-mode-panel')).toBeVisible();
  await window.getByTestId('settings-section-general').focus();
  await window.keyboard.press('ArrowDown');
  await expect(window.getByTestId('settings-section-appearance')).toHaveAttribute('aria-selected', 'true');
  await expect(window.getByTestId('theme')).toBeVisible();
  await window.keyboard.press('ArrowUp');
  await window.keyboard.press('ArrowUp');
  // Up from the first section goes round to the last one.
  await expect(window.getByTestId('settings-section-about')).toHaveAttribute('aria-selected', 'true');
  await expect(window.getByTestId('about')).toBeVisible();
  expect(launched.errors).toEqual([]);
});
