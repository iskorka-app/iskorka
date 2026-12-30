import { expect, test } from '@playwright/test';
import type { Locator, Page } from '@playwright/test';
import { rmSync } from 'node:fs';

import { launchApp } from './app.ts';
import type { LaunchedApp } from './app.ts';
import { outputLine, seedProfile } from './elixir.ts';
import type { SeedOptions } from './elixir.ts';

// Go to Definition in a Gleam tab: to the tab's own names in its code, and to
// those of a package in its source, which opens over the code to be read.
// The stdlib comes with the app, so there is nothing to install.

let launched: LaunchedApp | undefined;
let root: string | undefined;

test.afterEach(async () => {
  await launched?.close();
  launched = undefined;
  if (root) rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  root = undefined;
});

async function launchGleam(code: string, options: SeedOptions = {}): Promise<LaunchedApp> {
  const seeded = seedProfile(code, { environment: 'gleam-js', ...options });
  root = seeded.root;
  launched = await launchApp({ userDataDirectory: seeded.profile });
  return launched;
}

const GO_TO_KEY = process.platform === 'darwin' ? 'Meta' : 'Control';
const LINE_END_KEY = process.platform === 'darwin' ? 'Meta+ArrowRight' : 'End';
const PEEK_KEY = process.platform === 'linux' ? 'Control+Shift+F10' : 'Alt+F12';
const BACK_KEY = process.platform === 'darwin' ? 'Control+Minus' : 'Alt+ArrowLeft';

const code = (page: Page): Locator => page.getByTestId('code-editor');
const source = (page: Page): Locator => page.getByTestId('package-source');
/** The line with `text` in an editor; its spaces are non-breaking. */
const lineWith = (editor: Locator, text: string): Locator => editor.locator('.view-line').filter({ hasText: text });

/** Puts the cursor in a word of an editor. */
const clickWord = (editor: Locator, line: string, word: string): Promise<void> => lineWith(editor, line).getByText(word).first().click();

/** Presses F12 on a word and waits for where it leads. */
async function goToDefinition(page: Page, editor: Locator, line: string, word: string, arrived: () => Promise<void>): Promise<void> {
  await clickWord(editor, line, word);
  await page.keyboard.press('F12');
  await arrived();
}

const showsSource = (page: Page, module: string, line: string) => async (): Promise<void> => {
  await expect(page.getByTestId('package-source-module')).toHaveText(module, { timeout: 15_000 });
  await expect(lineWith(source(page), line)).toBeVisible();
};

/** Waits for the cursor to be on a line with `text`. A line in view proves no jump: it may have been in view before. */
const expectCursorOn = (editor: Locator, text: string): Promise<void> =>
  expect
    .poll(async () => {
      const cursor = await editor.locator('.cursor').first().boundingBox();
      const tops = await lineWith(editor, text).evaluateAll((lines) => lines.map((line) => line.getBoundingClientRect().top));
      return cursor !== null && tops.some((top) => Math.abs(top - cursor.y) < 1);
    }, { timeout: 15_000 })
    .toBe(true);

const LIST_MAP = 'import gleam/list\nlist.map([1, 2], fn(x) { x * 2 })\n';

test("should go to the definition of the tab's own function, with the key and with a click", async () => {
  const { window: page, errors } = await launchGleam('double(4)\n\nfn double(n: Int) -> Int {\n  n * 2\n}\n');
  await expect(outputLine(page, 1)).toHaveText('8', { timeout: 15_000 });

  await clickWord(code(page), 'double(4)', 'double');
  await page.keyboard.press('F12');
  await expectCursorOn(code(page), 'fn double(');
  await page.keyboard.press(LINE_END_KEY);
  await page.keyboard.type(' // here');
  await expect(lineWith(code(page), 'fn double(n: Int) -> Int { // here')).toBeVisible();

  await page.keyboard.down(GO_TO_KEY);
  await clickWord(code(page), 'double(4)', 'double');
  await page.keyboard.up(GO_TO_KEY);
  await expectCursorOn(code(page), 'fn double(');
  await expect(source(page)).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('should show the source of a stdlib function over the code, only to be read, and give the code back on Esc', async ({}, testInfo) => {
  const { window: page, errors } = await launchGleam(LIST_MAP);
  await expect(outputLine(page, 2)).toHaveText('[2, 4]', { timeout: 15_000 });

  await goToDefinition(page, code(page), 'list.map(', 'map', showsSource(page, 'gleam/list', 'pub fn map('));
  await expect(page.getByTestId('package-source-package')).toHaveText(/^gleam_stdlib \d+\.\d+\.\d+$/);
  await expect(outputLine(page, 2)).toBeVisible();
  await testInfo.attach('source', { body: await page.screenshot(), contentType: 'image/png' });

  await page.keyboard.type('zzz');
  await expect(lineWith(source(page), 'zzz')).toHaveCount(0);
  // Nor is a logpoint put on the line of the tab that is out of sight.
  await page.keyboard.press('F9');
  await page.keyboard.press('Escape');
  await expect(source(page)).toHaveCount(0);

  await expect(page.locator('.logpoint-glyph')).toHaveCount(0);

  // The cursor is where it was, in `map`, and typing changes the tab and its value again.
  await page.keyboard.press(LINE_END_KEY);
  await page.keyboard.type(' |> list.reverse');
  await expect(outputLine(page, 2)).toHaveText('[4, 2]', { timeout: 15_000 });
  expect(errors).toEqual([]);
});

test('should open the source with a click on a name, underlined while the key is held', async ({}, testInfo) => {
  const { window: page, errors } = await launchGleam(LIST_MAP);
  await expect(outputLine(page, 2)).toHaveText('[2, 4]', { timeout: 15_000 });
  const word = lineWith(code(page), 'list.map(').getByText('map').first();

  await page.keyboard.down(GO_TO_KEY);
  await expect(async () => {
    await page.mouse.move(0, 0);
    await word.hover({ force: true });
    await expect(code(page).locator('.goto-definition-link')).toBeVisible({ timeout: 2000 });
  }).toPass({ timeout: 15_000 });
  await testInfo.attach('link', { body: await page.screenshot(), contentType: 'image/png' });
  await code(page).locator('.goto-definition-link').first().click();
  await page.keyboard.up(GO_TO_KEY);

  await showsSource(page, 'gleam/list', 'pub fn map(')();
  expect(errors).toEqual([]);
});

test('should open the source from the context menu', async () => {
  const { window: page, errors } = await launchGleam(LIST_MAP);
  await expect(outputLine(page, 2)).toHaveText('[2, 4]', { timeout: 15_000 });

  await lineWith(code(page), 'list.map(').getByText('map').first().click({ button: 'right' });
  // A menu that has just opened lets a click pass: it may be the end of the one that opened it.
  const item = page.getByRole('menuitem', { name: 'Go to Definition' });
  await expect(async () => {
    await item.click({ timeout: 1000 });
    await expect(item).toHaveCount(0, { timeout: 1000 });
  }).toPass({ timeout: 10_000 });

  await showsSource(page, 'gleam/list', 'pub fn map(')();
  // It has the focus, so Esc reaches it.
  await page.keyboard.press('Escape');
  await expect(source(page)).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('should stay where it is, and quietly, on the definition itself', async () => {
  const { window: page, errors } = await launchGleam('fn double(n: Int) -> Int {\n  n * 2\n}\n\ndouble(4)');
  await expect(outputLine(page, 5)).toHaveText('8', { timeout: 15_000 });

  await clickWord(code(page), 'fn double(', 'double');
  await page.keyboard.press('F12');
  await page.waitForTimeout(500);

  await expect(page.locator('.monaco-editor-overlaymessage')).toHaveCount(0);
  await expectCursorOn(code(page), 'fn double(');
  expect(errors).toEqual([]);
});

test('should follow a name inside the source, show its type, and go back step by step', async ({}, testInfo) => {
  const { window: page, errors } = await launchGleam(LIST_MAP);
  await expect(outputLine(page, 2)).toHaveText('[2, 4]', { timeout: 15_000 });
  await goToDefinition(page, code(page), 'list.map(', 'map', showsSource(page, 'gleam/list', 'pub fn map('));

  await expect(async () => {
    await page.mouse.move(0, 0);
    await lineWith(source(page), 'map_loop(list, fun, [])').getByText('map_loop').first().hover({ force: true });
    await expect(page.locator('.monaco-hover').filter({ hasText: 'fn(List(a), fn(a) -> b, List(b)) -> List(b)' }).first()).toBeVisible({ timeout: 2000 });
  }).toPass({ timeout: 15_000 });
  await testInfo.attach('type in the source', { body: await page.screenshot(), contentType: 'image/png' });
  await page.mouse.move(0, 0);

  await goToDefinition(page, source(page), 'map_loop(list, fun, [])', 'map_loop', () => expectCursorOn(source(page), 'fn map_loop('));
  await goToDefinition(page, source(page), '[] -> reverse(acc)', 'reverse', () => expectCursorOn(source(page), 'pub fn reverse('));

  // Each step back is where it was left: at the name that led on.
  await page.keyboard.press(BACK_KEY);
  await expectCursorOn(source(page), '[] -> reverse(acc)');
  await page.getByTestId('package-source-back').click();
  await expectCursorOn(source(page), 'map_loop(list, fun, [])');
  await page.getByTestId('package-source-back').click();
  await expect(source(page)).toHaveCount(0);
  await page.keyboard.press(LINE_END_KEY);
  await page.keyboard.type(' |> list.reverse');
  await expect(outputLine(page, 2)).toHaveText('[4, 2]', { timeout: 15_000 });
  expect(errors).toEqual([]);
});

test('should give way to the code when an output line is clicked or another tab is shown', async () => {
  const { window: page, errors } = await launchGleam(LIST_MAP, { moreDrafts: [{ id: 'second', code: '1 + 1', environment: 'gleam-js' }] });
  await expect(outputLine(page, 2)).toHaveText('[2, 4]', { timeout: 15_000 });
  const open = () => goToDefinition(page, code(page), 'list.map(', 'map', showsSource(page, 'gleam/list', 'pub fn map('));

  await open();
  // Beside the value: a click on a list opens it in the inspector.
  const row = await outputLine(page, 2).boundingBox();
  await outputLine(page, 2).click({ position: { x: (row?.width ?? 0) - 10, y: 4 } });
  await expect(source(page)).toHaveCount(0);

  await open();
  await page.getByRole('tab').nth(1).click();
  await expect(source(page)).toHaveCount(0);
  await expect(lineWith(code(page), '1 + 1')).toBeVisible();
  await page.getByRole('tab').nth(0).click();
  await expect(source(page)).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('should peek at a definition without letting the source be changed', async ({}, testInfo) => {
  const { window: page, errors } = await launchGleam(`${LIST_MAP}\n\n\n\n`);
  await expect(outputLine(page, 2)).toHaveText('[2, 4]', { timeout: 15_000 });

  await clickWord(code(page), 'list.map(', 'map');
  await page.keyboard.press(PEEK_KEY);
  const peek = page.locator('.peekview-widget');
  await expect(lineWith(peek, 'pub fn map(')).toBeVisible({ timeout: 15_000 });
  await testInfo.attach('peek', { body: await page.screenshot(), contentType: 'image/png' });
  await clickWord(peek, 'pub fn map(', 'map');
  await page.keyboard.type('zzz');
  await expect(lineWith(peek, 'zzz')).toHaveCount(0);
  await expect(lineWith(peek, 'pub fn map(')).toBeVisible();

  // On to the source itself: the peek does not stay over it, nor over the code after it.
  await peek.locator('.ref-tree .monaco-list-row').first().dblclick();
  await showsSource(page, 'gleam/list', 'pub fn map(')();
  await expect(peek).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(source(page)).toHaveCount(0);
  await expect(peek).toHaveCount(0);

  // The same from a name inside the peek.
  await page.keyboard.press(PEEK_KEY);
  await expect(lineWith(peek, 'map_loop(list, fun, [])')).toBeVisible();
  await goToDefinition(page, peek, 'map_loop(list, fun, [])', 'map_loop', showsSource(page, 'gleam/list', 'fn map_loop('));
  await expect(peek).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('should say so when there is no definition', async () => {
  const { window: page, errors } = await launchGleam('let a: Int = 1\na');
  await expect(outputLine(page, 2)).toHaveText('1', { timeout: 15_000 });

  await clickWord(code(page), 'let a: Int', 'Int');
  await page.keyboard.press('F12');

  await expect(page.locator('.monaco-editor-overlaymessage')).toContainText("No definition found for 'Int'", { timeout: 15_000 });
  await expect(source(page)).toHaveCount(0);
  expect(errors).toEqual([]);
});
