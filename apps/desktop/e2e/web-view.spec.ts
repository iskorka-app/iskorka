import { expect, test } from '@playwright/test';
import type { ElectronApplication, FrameLocator, Page } from '@playwright/test';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { chooseEnvironment, launchApp, openSettings } from './app.ts';
import type { LaunchedApp } from './app.ts';
import { installReact } from './react-store.ts';

// The web view panel: a Browser draft's page shown under its output.

let launched: LaunchedApp | undefined;
let profile: string | undefined;

test.afterEach(async () => {
  await launched?.close();
  launched = undefined;
  if (profile) rmSync(profile, { recursive: true, force: true });
  profile = undefined;
});

function seedProfile(code: string, environment = 'browser'): string {
  profile = mkdtempSync(path.join(os.tmpdir(), 'iskorka-e2e-web-view-'));
  writeFileSync(path.join(profile, 'drafts.json'), JSON.stringify({ open: [{ id: 'draft', code, environment }], activeId: 'draft', closed: [] }));
  return profile;
}

const outputLine = (window: Page, line: number) => window.locator(`[data-testid="output-line"][data-line="${line}"]`);

async function replaceCode(window: Page, code: string): Promise<void> {
  await window.getByTestId('code-editor').locator('.view-lines').click();
  await window.keyboard.press('ControlOrMeta+A');
  await window.keyboard.type(code);
}

/** The draft's page, as Playwright sees every web contents of the app. */
async function draftPage(app: ElectronApplication): Promise<Page> {
  await expect.poll(() => app.windows().some((page) => page.url().startsWith('runner://'))).toBe(true);
  const page = app.windows().find((candidate) => candidate.url().startsWith('runner://'));
  if (!page) throw new Error('no page of the Browser draft');
  return page;
}

/** The document of the current run: each run gets a fresh frame of the page. */
const runFrame = (page: Page): FrameLocator => page.frameLocator('iframe');

/** Where main shows the pages over the window, in window coordinates. */
const shownPages = (app: ElectronApplication) =>
  app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.contentView.children.map((view) => view.getBounds()) ?? []);

async function slotBounds(window: Page): Promise<{ x: number; y: number; width: number; height: number }> {
  const box = await window.getByTestId('web-view-slot').boundingBox();
  if (!box) throw new Error('no web view slot');
  return { x: Math.round(box.x), y: Math.round(box.y), width: Math.round(box.width), height: Math.round(box.height) };
}

/**
 * Whether main shows the one page right over the slot, both read on each
 * poll: the layout may settle more than once (under Xvfb with no window
 * manager a resized window took a second size), so the slot is not read once
 * up front. Anything else comes back as what was seen, for the failure.
 */
async function pageOverSlot(app: ElectronApplication, window: Page): Promise<string> {
  const [shown, slot] = await Promise.all([shownPages(app), slotBounds(window)]);
  return JSON.stringify(shown) === JSON.stringify([slot]) ? 'over the slot' : JSON.stringify({ shown, slot });
}

const COUNTER = [
  "import { useEffect, useState } from 'react'",
  "import { createRoot } from 'react-dom/client'",
  'function Counter() {',
  '  const [count, setCount] = useState(0)',
  "  useEffect(() => console.log('clicks', count), [count])",
  '  return <button id="counter" onClick={() => setCount(count + 1)}>Clicked {count}</button>',
  '}',
  "createRoot(document.getElementById('root')!).render(<Counter />)",
].join('\n');

test('should show the page of a Browser draft over its slot and take clicks', async ({}, testInfo) => {
  const directory = seedProfile(COUNTER);
  installReact(directory);
  launched = await launchApp({ userDataDirectory: directory });
  const { app, window } = launched;
  const run = runFrame(await draftPage(app));
  await expect(run.locator('#counter')).toHaveText('Clicked 0', { timeout: 15_000 });
  await expect.poll(() => pageOverSlot(app, window)).toBe('over the slot');

  await run.locator('#counter').click();
  await run.locator('#counter').click();
  await expect(run.locator('#counter')).toHaveText('Clicked 2');
  await expect(outputLine(window, 5)).toContainText('clicks 2');
  // The output keeps facing its lines: the page sits under it, not above.
  const codeLine = await window.getByTestId('code-editor').locator('.view-line').nth(4).boundingBox();
  const entryLine = await outputLine(window, 5).boundingBox();
  expect(Math.abs((codeLine?.y ?? 0) - (entryLine?.y ?? Number.POSITIVE_INFINITY))).toBeLessThan(2);
  await testInfo.attach('web view', { body: await window.screenshot(), contentType: 'image/png' });
  expect(launched.errors).toEqual([]);
});

test('should start every run with an empty root', async () => {
  launched = await launchApp({ userDataDirectory: seedProfile("document.getElementById('root')!.append('first')") });
  const { app, window } = launched;
  const page = await draftPage(app);
  await expect(runFrame(page).locator('#root')).toHaveText('first');
  await window.getByTestId('code-editor').locator('.view-lines').click();
  await window.keyboard.press('ControlOrMeta+A');
  await window.keyboard.type("document.getElementById('root')!.append('second')");
  await expect(runFrame(page).locator('#root')).toHaveText('second');
  // One frame per run: the previous run's document is gone, not hidden.
  await expect(page.locator('iframe')).toHaveCount(1);
});

test('should keep the page over its slot when the splitter moves and the window resizes', async () => {
  launched = await launchApp({ userDataDirectory: seedProfile('1 + 1') });
  const { app, window } = launched;
  await expect(outputLine(window, 1)).toHaveText('2');
  const before = await slotBounds(window);
  await window.getByTestId('web-view-splitter').focus();
  for (let step = 0; step < 5; step++) await window.keyboard.press('ArrowUp');
  await expect.poll(async () => (await slotBounds(window)).height).toBeGreaterThan(before.height);
  await expect.poll(() => pageOverSlot(app, window)).toBe('over the slot');

  await app.evaluate(({ BrowserWindow }) => {
    const shown = BrowserWindow.getAllWindows()[0];
    const [width = 0, height = 0] = shown?.getContentSize() ?? [];
    shown?.setContentSize(width - 120, height - 80);
  });
  await expect.poll(async () => (await slotBounds(window)).width).toBeLessThan(before.width);
  await expect.poll(() => pageOverSlot(app, window)).toBe('over the slot');
});

test('should take the page away for the settings dialog, the environment list, a Node draft and the toggle', async () => {
  launched = await launchApp({ userDataDirectory: seedProfile('1 + 1') });
  const { app, window } = launched;
  await expect(outputLine(window, 1)).toHaveText('2');
  await expect.poll(async () => (await shownPages(app)).length).toBe(1);

  await openSettings(app, window, 'general');
  await expect.poll(async () => (await shownPages(app)).length).toBe(0);
  await window.keyboard.press('Escape');
  await expect.poll(async () => (await shownPages(app)).length).toBe(1);

  // The list hangs down over the output pane, where the page is drawn over the window.
  await window.getByTestId('environment-picker').click();
  await expect.poll(async () => (await shownPages(app)).length).toBe(0);
  await window.keyboard.press('Escape');
  await expect.poll(async () => (await shownPages(app)).length).toBe(1);

  await window.getByTestId('web-view-toggle').click();
  await expect(window.getByTestId('web-view-slot')).toHaveCount(0);
  await expect.poll(async () => (await shownPages(app)).length).toBe(0);
  await window.getByTestId('web-view-toggle').click();
  await expect.poll(async () => (await shownPages(app)).length).toBe(1);

  await chooseEnvironment(window, 'Node');
  await expect(window.getByTestId('web-view-toggle')).toHaveCount(0);
  await expect(window.getByTestId('web-view-slot')).toHaveCount(0);
  await expect.poll(async () => (await shownPages(app)).length).toBe(0);
  expect(launched.errors).toEqual([]);
});

// A page turned off with the toggle says so where it was, so it is not lost without a trace.
test('should say where the page went when the toggle hid it, and bring it back from there', async ({}, testInfo) => {
  launched = await launchApp({ userDataDirectory: seedProfile('1 + 1') });
  const { app, window } = launched;
  await expect.poll(async () => (await shownPages(app)).length).toBe(1);
  await expect(window.getByTestId('web-view-hidden')).toHaveCount(0);

  await window.getByTestId('web-view-toggle').click();
  await expect(window.getByTestId('web-view-hidden')).toContainText('page of this tab is hidden');
  await testInfo.attach('page hidden', { body: await window.screenshot(), contentType: 'image/png' });
  await window.getByTestId('web-view-show').click();
  await expect(window.getByTestId('web-view-hidden')).toHaveCount(0);
  await expect.poll(async () => (await shownPages(app)).length).toBe(1);
  await expect(window.getByTestId('web-view-toggle')).toHaveAttribute('aria-pressed', 'true');
  expect(launched.errors).toEqual([]);
});

test('should draw on a canvas in the web view', async ({}, testInfo) => {
  const code = [
    "const canvas = document.createElement('canvas')",
    'canvas.width = 120',
    'canvas.height = 80',
    "document.getElementById('root')!.append(canvas)",
    "const context = canvas.getContext('2d')!",
    "context.fillStyle = 'rgb(200, 40, 60)'",
    'context.fillRect(0, 0, 120, 80)',
    'Array.from(context.getImageData(10, 10, 1, 1).data)',
  ].join('\n');
  launched = await launchApp({ userDataDirectory: seedProfile(code) });
  const { app, window } = launched;
  await expect(outputLine(window, 8)).toHaveText('[200, 40, 60, 255]');
  const page = await draftPage(app);
  await expect(runFrame(page).locator('canvas')).toHaveCount(1);
  await testInfo.attach('canvas', { body: await page.screenshot(), contentType: 'image/png' });
});

// Each keystroke runs the code again in a fresh document of the page; loading
// it took the keyboard from the editor, so every character cost a click. Focus
// is real only in a shown, focused window: CI's virtual display, or a local
// run that asks for it (it takes the user's focus).
test('should keep the keyboard in the editor while a Browser draft runs after each keystroke', async () => {
  test.skip(!process.env.CI && process.env.ISKORKA_REAL_MOUSE !== '1', 'needs a window with real focus: CI, or ISKORKA_REAL_MOUSE=1');
  launched = await launchApp({ userDataDirectory: seedProfile('1'), realWindow: true });
  const { app, window } = launched;
  await expect(outputLine(window, 1)).toHaveText('1');
  // A click through Playwright does not move native focus between web contents;
  // focusing the window's page from main stands for the user's click in the editor.
  await app.evaluate(({ app: electronApp, BrowserWindow }) => {
    electronApp.focus({ steal: true });
    const shown = BrowserWindow.getAllWindows()[0];
    shown?.focus();
    shown?.webContents.focus();
  });
  await window.getByTestId('code-editor').locator('.view-lines').click();
  await window.keyboard.press('End');
  const focus = () =>
    app.evaluate(({ BrowserWindow, webContents }) => {
      const shown = BrowserWindow.getAllWindows()[0];
      return {
        editor: shown?.webContents.isFocused() ?? false,
        page: webContents.getAllWebContents().some((contents) => contents !== shown?.webContents && contents.isFocused()),
      };
    });
  await expect.poll(focus).toEqual({ editor: true, page: false });
  let typed = '1';
  for (const digit of ['2', '3', '4']) {
    await window.keyboard.type(digit);
    typed += digit;
    await expect(outputLine(window, 1)).toHaveText(typed);
    // The fresh document has loaded by now; focus must still be in the editor.
    await window.waitForTimeout(300);
    expect(await focus()).toEqual({ editor: true, page: false });
  }
});

// `top.close()` itself does nothing; the frame's own `close`, called on the top window, closes the page.
const runnerPageCount = (app: ElectronApplication): Promise<number> =>
  app.evaluate(({ webContents }) => webContents.getAllWebContents().filter((contents) => contents.getURL().startsWith('runner://')).length);

for (const { name, environment } of [
  { name: 'Browser', environment: 'browser' },
  { name: 'Browser + Node', environment: 'browser-node' },
]) {
  test(`should keep the page and the window of a ${name} draft whose code calls top.close()`, async () => {
    const code = "40 + 2\nsetTimeout(() => { top.close(); setTimeout(() => console.log('still here'), 500) }, 300)";
    launched = await launchApp({ userDataDirectory: seedProfile(code, environment) });
    const { app, window, errors } = launched;
    await expect(outputLine(window, 2)).toContainText('still here');
    expect(await runnerPageCount(app)).toBe(1);
    expect(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)).toBe(1);

    await replaceCode(window, '50 + 3');
    await expect(outputLine(window, 1)).toHaveText('53');
    expect(errors).toEqual([]);
  });

  test(`should run a ${name} draft again each time its code closed the page`, async () => {
    const closing = (value: string): string => `${value}\nsetTimeout(() => close.call(top), 300)`;
    const directory = seedProfile(closing('40 + 2'), environment);
    launched = await launchApp({ userDataDirectory: directory });
    const { app, window, errors } = launched;
    await expect(outputLine(window, 1)).toHaveText('42');
    await expect.poll(() => runnerPageCount(app)).toBe(0);

    // Meanwhile the panel still moves, hides and shows what is left of the page.
    await window.getByTestId('web-view-toggle').click();
    await expect.poll(async () => (await shownPages(app)).length).toBe(0);
    await window.getByTestId('web-view-toggle').click();
    await expect(window.getByTestId('web-view-slot')).toBeVisible();
    const { width } = await slotBounds(window);
    await app.evaluate(({ BrowserWindow }) => {
      const shown = BrowserWindow.getAllWindows()[0];
      const [contentWidth = 0, contentHeight = 0] = shown?.getContentSize() ?? [];
      shown?.setContentSize(contentWidth - 120, contentHeight - 80);
    });
    await expect.poll(async () => (await slotBounds(window)).width).toBeLessThan(width);

    // Another value each time: the old output must not pass for the new run's.
    for (const { code, value } of [
      { code: closing('50 + 3'), value: '53' },
      { code: closing('60 + 4'), value: '64' },
    ]) {
      await replaceCode(window, code);
      await expect(outputLine(window, 1)).toHaveText(value);
      await expect.poll(() => runnerPageCount(app)).toBe(0);
    }

    await replaceCode(window, '70 + 5');
    await expect(outputLine(window, 1)).toHaveText('75');
    await expect(window.getByTestId('run-button')).toHaveAttribute('data-status', 'completed');
    await expect.poll(() => runnerPageCount(app)).toBe(1);
    await expect.poll(() => pageOverSlot(app, window)).toBe('over the slot');
    await expect(window.getByTestId('line-error')).toHaveCount(0);
    expect(errors).toEqual([]);
    expect(existsSync(path.join(directory, 'logs', 'main.log'))).toBe(false);
  });
}

test('should stop a run whose code closed the page and run the next code', async () => {
  launched = await launchApp({ userDataDirectory: seedProfile('40 + 2\nsetTimeout(() => close.call(top), 300)\nawait new Promise(() => undefined)') });
  const { app, window, errors } = launched;
  const runButton = window.getByTestId('run-button');
  await expect(outputLine(window, 1)).toHaveText('42');
  await expect.poll(() => runnerPageCount(app)).toBe(0);
  // The button turns from Run to Stop only once the run has gone a moment; a click before that runs the code again.
  await expect(runButton).toHaveAccessibleName('Stop');
  await runButton.click();
  await expect(runButton).toHaveAttribute('data-status', 'stopped');

  await replaceCode(window, '50 + 3');
  await expect(outputLine(window, 1)).toHaveText('53');
  await expect(runButton).toHaveAttribute('data-status', 'completed');
  expect(errors).toEqual([]);
});
