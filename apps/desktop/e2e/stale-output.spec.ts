import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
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

/** Starts the app with these settings already saved, as after an earlier session. */
async function launchWithSettings(settings: Record<string, unknown>): Promise<LaunchedApp> {
  profile = mkdtempSync(path.join(os.tmpdir(), 'iskorka-e2e-stale-'));
  writeFileSync(path.join(profile, 'settings.json'), JSON.stringify(settings));
  launched = await launchApp({ userDataDirectory: profile });
  return launched;
}

/** Replaces the whole code at once, as a paste would: one edit, one autorun. */
async function setCode(window: Page, lines: string[]): Promise<void> {
  await window.getByTestId('code-editor').locator('.view-lines').click();
  await window.keyboard.press('ControlOrMeta+A');
  // Cleared first: typed over a selection, a leading bracket would leave Monaco's auto-closed pair behind.
  await window.keyboard.press('Backspace');
  await window.keyboard.insertText(lines.join('\n'));
}

// A wait in the middle, like a slow request: the lines above it rerun at once,
// the lines below it only after the wait.
const WAIT_MS = 3000;
const waitInTheMiddle = (age: number): string[] => [
  `const user = { name: 'Ada', age: ${age} }`,
  'user.age * 2',
  `await new Promise((resolve) => setTimeout(resolve, ${WAIT_MS}))`,
  'user.name.toUpperCase()',
  "user.name + ' is ' + user.age",
];

const outputLine = (window: Page, line: number) => window.locator(`[data-testid="output-line"][data-line="${line}"]`);
const chronologicalRow = (window: Page, line: number) => window.locator(`[data-testid="chronological-entry"][data-line="${line}"]`);
const inlineValue = (window: Page, text: string) => window.getByTestId('code-editor').locator('.inline-value', { hasText: text });

test('should keep the lines a run has not reached yet stale, and the lines it reached current', async ({}, testInfo) => {
  launched = await launchApp();
  const { window, errors } = launched;
  await setCode(window, waitInTheMiddle(36));
  await expect(outputLine(window, 5)).toHaveText('Ada is 36', { timeout: WAIT_MS * 3 });

  await setCode(window, waitInTheMiddle(37));
  await expect(outputLine(window, 2)).toHaveText('74');
  await expect(outputLine(window, 2)).not.toHaveClass(/output-stale/);
  await expect(outputLine(window, 4)).toHaveClass(/output-stale/);
  await expect(outputLine(window, 5)).toHaveText('Ada is 36');
  await expect(outputLine(window, 5)).toHaveClass(/output-stale/);
  await testInfo.attach('waiting', { body: await window.screenshot(), contentType: 'image/png' });

  await expect(outputLine(window, 5)).toHaveText('Ada is 37', { timeout: WAIT_MS * 3 });
  await expect(window.locator('[data-testid="output-line"].output-stale')).toHaveCount(0);
  await expect(window.getByTestId('output-pane').locator('.output')).toHaveAttribute('data-stale', 'false');
  expect(errors).toEqual([]);
});

test('should drop the lines a run did not reach once it ends', async () => {
  launched = await launchApp();
  const { window, errors } = launched;
  await setCode(window, waitInTheMiddle(36));
  await expect(outputLine(window, 5)).toHaveText('Ada is 36', { timeout: WAIT_MS * 3 });

  await setCode(window, ["const user = { name: 'Ada', age: 36 }", 'user.age * 2']);
  await expect(outputLine(window, 2)).toHaveText('72');
  await expect(outputLine(window, 4)).toHaveCount(0);
  await expect(outputLine(window, 5)).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('should keep the stale lines last in the chronological output', async () => {
  const { window, errors } = await launchWithSettings({ outputOrder: 'chronological' });
  await setCode(window, waitInTheMiddle(36));
  await expect(chronologicalRow(window, 5)).toContainText('Ada is 36', { timeout: WAIT_MS * 3 });

  await setCode(window, waitInTheMiddle(37));
  await expect(chronologicalRow(window, 2)).toContainText('74');
  await expect(chronologicalRow(window, 2)).not.toHaveClass(/output-stale/);
  await expect(chronologicalRow(window, 5)).toHaveClass(/output-stale/);
  await expect(window.getByTestId('chronological-entry').first()).toHaveAttribute('data-line', '2');

  await expect(chronologicalRow(window, 5)).toContainText('Ada is 37', { timeout: WAIT_MS * 3 });
  await expect(window.locator('[data-testid="chronological-entry"].output-stale')).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('should mark the stale values inline in the editor', async () => {
  const { window, errors } = await launchWithSettings({ outputMode: 'inline' });
  await setCode(window, waitInTheMiddle(36));
  await expect(inlineValue(window, 'Ada is 36')).toBeVisible({ timeout: WAIT_MS * 3 });

  await setCode(window, waitInTheMiddle(37));
  await expect(inlineValue(window, '74')).not.toHaveClass(/inline-value-stale/);
  await expect(inlineValue(window, 'Ada is 36')).toHaveClass(/inline-value-stale/);

  await expect(inlineValue(window, 'Ada is 37')).toBeVisible({ timeout: WAIT_MS * 3 });
  await expect(window.getByTestId('code-editor').locator('.inline-value-stale')).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("should mark the previous run's error stale and take its marker off the code while the run goes", async ({}, testInfo) => {
  launched = await launchApp();
  const { window, errors } = launched;
  // The TypeScript worker sees nothing wrong here, so any underline is the run's.
  const failing = (age: number): string[] => [
    `const user = { name: 'Ada', age: ${age} }`,
    `await new Promise((resolve) => setTimeout(resolve, user.age > 36 ? ${WAIT_MS} : 0))`,
    "if (user.age === 36) throw new Error('boom')",
    "'after'",
  ];
  const squiggles = window.getByTestId('code-editor').locator('.squiggly-error');
  await setCode(window, failing(36));
  await expect(outputLine(window, 3).getByTestId('line-error')).toHaveText('Error: boom', { timeout: WAIT_MS * 3 });
  await expect(squiggles.first()).toBeVisible();

  await setCode(window, failing(37));
  await expect(outputLine(window, 3).getByTestId('line-error')).toHaveClass(/output-stale/);
  await expect(squiggles).toHaveCount(0);
  await testInfo.attach('stale-error', { body: await window.screenshot(), contentType: 'image/png' });

  await expect(outputLine(window, 4)).toHaveText('after', { timeout: WAIT_MS * 3 });
  await expect(outputLine(window, 3)).toHaveCount(0);
  expect(errors).toEqual([]);
});

/** Waits on line 5 of `waitInTheMiddle` and returns how its stale row is drawn. */
async function staleLook(window: Page): Promise<{ opacity: string; background: string }> {
  await setCode(window, waitInTheMiddle(36));
  await expect(outputLine(window, 5)).toHaveText('Ada is 36', { timeout: WAIT_MS * 3 });
  await setCode(window, waitInTheMiddle(37));
  await expect(outputLine(window, 5)).toHaveClass(/output-stale/);
  const row = outputLine(window, 5);
  return {
    opacity: await row.getByTestId('entry').evaluate((entry) => getComputedStyle(entry).opacity),
    background: await row.evaluate((element) => getComputedStyle(element).backgroundImage),
  };
}

test('should dim and hatch the stale output by default', async ({}, testInfo) => {
  for (const theme of ['github-light', 'one-dark']) {
    const { window, errors } = await launchWithSettings({ theme });
    const look = await staleLook(window);
    expect(look.opacity).toBe('0.4');
    expect(look.background).toContain('repeating-linear-gradient');
    await testInfo.attach(`stale-${theme}`, { body: await window.screenshot(), contentType: 'image/png' });
    expect(errors).toEqual([]);
    await launched?.close();
    launched = undefined;
    if (profile) rmSync(profile, { recursive: true, force: true });
    profile = undefined;
  }
});

test('should only hatch the stale output when dimming is turned off', async () => {
  const { window, errors } = await launchWithSettings({ dimStaleOutput: false });
  const look = await staleLook(window);
  expect(look.opacity).toBe('1');
  expect(look.background).toContain('repeating-linear-gradient');
  expect(errors).toEqual([]);
});

test('should only dim the stale output when hatching is turned off', async () => {
  const { window, errors } = await launchWithSettings({ hatchStaleOutput: false });
  const look = await staleLook(window);
  expect(look.opacity).toBe('0.4');
  expect(look.background).toBe('none');
  expect(errors).toEqual([]);
});

test('should turn the marks on and off from the settings', async () => {
  launched = await launchApp();
  const { app, window, errors } = launched;
  await openSettings(app, window, 'general');
  await expect(window.getByTestId('dim-stale-output')).toBeChecked();
  await expect(window.getByTestId('hatch-stale-output')).toBeChecked();
  await window.getByTestId('hatch-stale-output').uncheck();
  await window.keyboard.press('Escape');
  await expect(window.locator('.app')).toHaveAttribute('data-stale-hatch', 'false');
  expect(errors).toEqual([]);
});

const pill = (window: Page) => window.getByTestId('run-pill');

test('should say a run goes, and that the dimmed lines are the previous run, until it ends', async ({}, testInfo) => {
  launched = await launchApp();
  const { window, errors } = launched;
  await setCode(window, waitInTheMiddle(36));
  await expect(pill(window)).toHaveText(/^running · \d+\.\d s$/);
  await expect(outputLine(window, 5)).toHaveText('Ada is 36', { timeout: WAIT_MS * 3 });
  await expect(pill(window)).toHaveCount(0);

  await setCode(window, waitInTheMiddle(37));
  await expect(pill(window)).toHaveText(/^Previous run · running · \d+\.\d s$/);
  await testInfo.attach('pill', { body: await window.screenshot(), contentType: 'image/png' });
  // The pill floats over the output: the entries stay opposite their lines.
  const lineTop = async (line: number): Promise<number> => (await outputLine(window, line).boundingBox())?.y ?? -1;
  expect(await lineTop(5)).toBeGreaterThan(await lineTop(4));
  await expect(pill(window)).toHaveCount(0, { timeout: WAIT_MS * 3 });
  expect(errors).toEqual([]);
});

test('should stop the run from the pill and say after how long', async () => {
  launched = await launchApp();
  const { window, errors } = launched;
  await setCode(window, waitInTheMiddle(36));
  await expect(outputLine(window, 2)).toHaveText('72');
  await pill(window).getByTestId('run-pill-stop').click();
  await expect(pill(window)).toHaveAttribute('data-state', 'stopped');
  await expect(pill(window)).toHaveText(/^Stopped after \d+\.\d s$/);
  await expect(outputLine(window, 5)).toHaveCount(0);
  await expect(pill(window)).toHaveCount(0, { timeout: 5000 });
  expect(errors).toEqual([]);
});

interface Seen {
  pill: boolean;
  stopButton: boolean;
  squiggleGone: boolean;
  staleOutput: boolean;
}
type Watched = typeof globalThis & { seen: Seen };

/** Notes from now on whether the page ever shows the pill or Stop, loses the error's underline, or marks output stale. */
async function watch(window: Page): Promise<void> {
  await window.evaluate(() => {
    const seen: Seen = { pill: false, stopButton: false, squiggleGone: false, staleOutput: false };
    (globalThis as Watched).seen = seen;
    new MutationObserver(() => {
      if (document.querySelector('[data-testid="run-pill"]')) seen.pill = true;
      if (document.querySelector('[data-testid="run-button"][aria-label="Stop"]')) seen.stopButton = true;
      if (!document.querySelector('[data-testid="code-editor"] .squiggly-error')) seen.squiggleGone = true;
      if (document.querySelector('.output-stale')) seen.staleOutput = true;
    }).observe(document.body, { subtree: true, childList: true, attributes: true });
  });
}
const seen = (window: Page): Promise<Seen> => window.evaluate(() => (globalThis as Watched).seen);

test('should show the pill only once a run has gone on for a moment', async () => {
  launched = await launchApp();
  const { window, errors } = launched;
  await window.evaluate(() => {
    const record = globalThis as typeof globalThis & { firstPill?: string };
    new MutationObserver(() => {
      record.firstPill ??= document.querySelector('[data-testid="run-pill"]')?.textContent ?? undefined;
    }).observe(document.body, { subtree: true, childList: true, characterData: true });
  });
  await setCode(window, waitInTheMiddle(36));
  await expect(pill(window)).toBeVisible();
  const first = await window.evaluate(() => (globalThis as typeof globalThis & { firstPill?: string }).firstPill);
  expect(Number(/running · (\d+\.\d) s/.exec(first ?? '')?.[1])).toBeGreaterThanOrEqual(0.5);
  expect(errors).toEqual([]);
});

test("should not flash the pill or Stop, or take the error's underline off, for a run that ends at once", async () => {
  launched = await launchApp();
  const { window, errors } = launched;
  await setCode(window, ['// comment', "throw new Error('boom')"]);
  const error = outputLine(window, 2).getByTestId('line-error');
  await expect(error).toHaveText('Error: boom');
  await expect(window.getByTestId('code-editor').locator('.squiggly-error').first()).toBeVisible();

  await watch(window);
  await window.keyboard.press('PageUp');
  await window.keyboard.press('End');
  await window.keyboard.type('s');
  await expect.poll(async () => (await seen(window)).staleOutput).toBe(true);
  await expect(error).not.toHaveClass(/output-stale/);
  expect(await seen(window)).toEqual({ pill: false, stopButton: false, squiggleGone: false, staleOutput: true });
  expect(errors).toEqual([]);
});

test("should light the tab's dot only once a run has gone on for a moment", async () => {
  launched = await launchApp();
  const { window, errors } = launched;
  await setCode(window, ['1 + 1']);
  await expect(outputLine(window, 1)).toHaveText('2');
  // How the dot looks the moment the tab says it runs; a CSS delay keeps it as it was.
  await window.evaluate(() => {
    const record = globalThis as typeof globalThis & { dotAtStart?: string };
    const tab = document.querySelector('[data-testid="draft-tab"][data-active="true"]');
    const dot = tab?.querySelector('.tab-status');
    if (!tab || !dot) throw new Error('no active tab dot');
    new MutationObserver(() => {
      if (tab.getAttribute('data-status') === 'running') record.dotAtStart ??= getComputedStyle(dot).visibility;
    }).observe(tab, { attributes: true, attributeFilter: ['data-status'] });
  });
  await setCode(window, waitInTheMiddle(36));
  const tab = window.locator('[data-testid="draft-tab"][data-active="true"]');
  await expect(tab).toHaveAttribute('data-status', 'running');
  expect(await window.evaluate(() => (globalThis as typeof globalThis & { dotAtStart?: string }).dotAtStart)).toBe('hidden');
  await expect.poll(() => tab.locator('.tab-status').evaluate((dot) => getComputedStyle(dot).visibility)).toBe('visible');
  expect(errors).toEqual([]);
});

test("should not flash the pill for code that doesn't parse for a moment while it is typed", async () => {
  launched = await launchApp();
  const { window, errors } = launched;
  await setCode(window, ['1 + 1']);
  await expect(outputLine(window, 1)).toHaveText('2');

  await watch(window);
  await window.keyboard.type(' +');
  await expect(outputLine(window, 1)).toHaveClass(/output-stale/);
  await window.keyboard.type(' 1');
  await expect(outputLine(window, 1)).toHaveText('3');
  expect((await seen(window)).pill).toBe(false);
  expect(errors).toEqual([]);
});

test("should say the code doesn't parse while the previous run's output is on screen", async () => {
  launched = await launchApp();
  const { window, errors } = launched;
  await setCode(window, ["const user = { name: 'Ada', age: 36 }", 'user.age * 2']);
  await expect(outputLine(window, 2)).toHaveText('72');
  await setCode(window, ["const user = { name: 'Ada', age: 36", 'user.age * 2']);
  await expect(pill(window)).toHaveAttribute('data-state', 'syntax');
  await expect(pill(window)).toHaveText("Previous run · the code doesn't parse");
  await expect(pill(window).getByTestId('run-pill-stop')).toHaveCount(0);
  await setCode(window, ["const user = { name: 'Ada', age: 36 }", 'user.age * 2']);
  await expect(pill(window)).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('should show the pill under the editor in inline mode', async () => {
  const { window, errors } = await launchWithSettings({ outputMode: 'inline' });
  await setCode(window, waitInTheMiddle(36));
  await expect(window.getByTestId('output-footer').getByTestId('run-pill')).toBeVisible();
  expect(errors).toEqual([]);
});

test("should keep the inspector open on the previous run's error and say so", async ({}, testInfo) => {
  launched = await launchApp();
  const { window, errors } = launched;
  const inspector = window.getByTestId('value-inspector');
  await setCode(window, ["const user = { name: 'Ada' }", "if (user.name === 'Ada') throw new Error('boom')"]);
  await outputLine(window, 2).getByTestId('line-error').click();
  await expect(inspector).toHaveAttribute('data-stale', 'false');

  await setCode(window, ["const user = { name: 'Bob' }", "if (user.name === 'Ada') throw new Error('boom')"]);
  await expect(outputLine(window, 2)).toHaveCount(0);
  await expect(inspector).toHaveAttribute('data-stale', 'true');
  await expect(inspector).toContainText('From the previous run');
  await expect(inspector).toContainText('Error: boom');
  await testInfo.attach('stale-inspector', { body: await window.screenshot(), contentType: 'image/png' });
  expect(errors).toEqual([]);
});

test("should mark a value of the previous run in the inspector, and not the current run's", async () => {
  launched = await launchApp();
  const { window, errors } = launched;
  const inspector = window.getByTestId('value-inspector');
  await setCode(window, ['({ deep: { x: 1 } })']);
  await outputLine(window, 1).getByTestId('entry').click();
  await expect(inspector).toHaveAttribute('data-stale', 'false');

  await setCode(window, ['({ deep: { x: 2 } })']);
  await expect(outputLine(window, 1)).toHaveText('{ deep: { x: 2 } }');
  await expect(inspector).toHaveAttribute('data-stale', 'true');
  await outputLine(window, 1).getByTestId('entry').click();
  await expect(inspector).toHaveAttribute('data-stale', 'false');
  expect(errors).toEqual([]);
});

test("should dim the previous run's error in the chronological output", async () => {
  const { window, errors } = await launchWithSettings({ outputOrder: 'chronological' });
  const failing = (age: number): string[] => [
    `const user = { name: 'Ada', age: ${age} }`,
    `await new Promise((resolve) => setTimeout(resolve, user.age > 36 ? ${WAIT_MS} : 0))`,
    "if (user.age === 36) throw new Error('boom')",
  ];
  await setCode(window, failing(36));
  const errorRow = chronologicalRow(window, 3);
  await expect(errorRow).toContainText('Error: boom', { timeout: WAIT_MS * 3 });
  await setCode(window, failing(37));
  await expect(errorRow).toHaveClass(/output-stale/);
  expect(await errorRow.locator('.entry-error').evaluate((element) => getComputedStyle(element).opacity)).toBe('0.4');
  expect(errors).toEqual([]);
});
