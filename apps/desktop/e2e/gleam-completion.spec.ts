import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { rmSync } from 'node:fs';

import { launchApp } from './app.ts';
import type { LaunchedApp } from './app.ts';
import { outputLine, seedProfile } from './elixir.ts';

// What the editor of a Gleam tab knows of the code: names, types and docs
// from the language server of the app's gleam. Nothing to install, no network.

let launched: LaunchedApp | undefined;
let root: string | undefined;

test.afterEach(async () => {
  await launched?.close();
  launched = undefined;
  if (root) rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  root = undefined;
});

async function launchGleam(code: string): Promise<LaunchedApp> {
  const seeded = seedProfile(code, { environment: 'gleam-js' });
  root = seeded.root;
  launched = await launchApp({ userDataDirectory: seeded.profile });
  return launched;
}

const DOCUMENT_END_KEY = process.platform === 'darwin' ? 'Meta+ArrowDown' : 'Control+End';

async function typeAtEnd(page: Page, text: string): Promise<void> {
  await page.getByTestId('code-editor').locator('.view-lines').click();
  await page.keyboard.press(DOCUMENT_END_KEY);
  await page.keyboard.type(text);
}

const suggestion = (page: Page, name: string) => page.locator('.suggest-widget .monaco-list-row').filter({ hasText: name });
const editorText = (page: Page): Promise<string> => page.getByTestId('code-editor').locator('.view-lines').innerText().then((text) => text.replaceAll('\u00a0', ' '));

test("should complete a stdlib module's functions as they are typed, and run the result", async ({}, testInfo) => {
  const { window: page, errors } = await launchGleam('import gleam/list\n');

  await typeAtEnd(page, 'list.');
  await expect(suggestion(page, 'list.append').first()).toBeVisible({ timeout: 15_000 });
  await page.keyboard.type('rev');
  await expect(suggestion(page, 'list.reverse').first()).toBeVisible();
  // The selected row's text, its matched part too, in the theme's own text colour: Monaco's are made for a dark selection.
  const selected = page.locator('.suggest-widget .monaco-list-row.focused .monaco-highlighted-label .highlight').first();
  const textColour = await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--fg').trim());
  await expect.poll(() => selected.evaluate((part, colour) => {
    const sample = document.body.appendChild(document.createElement('span'));
    sample.style.color = colour;
    const same = getComputedStyle(sample).color === getComputedStyle(part).color;
    sample.remove();
    return same;
  }, textColour)).toBe(true);
  await testInfo.attach('completion', { body: await page.screenshot(), contentType: 'image/png' });
  await page.keyboard.press('Enter');
  await page.keyboard.type('([1, 2');

  await expect(outputLine(page, 2)).toHaveText('[2, 1]', { timeout: 15_000 });
  expect(errors).toEqual([]);
});

test('should import the module of a completed name, and take both back with one Undo', async () => {
  const { window: page, errors } = await launchGleam('let two = 2\n');

  await typeAtEnd(page, 'int.to_str');
  await expect(suggestion(page, 'int.to_string').first()).toBeVisible({ timeout: 15_000 });
  await page.keyboard.press('Enter');
  await expect.poll(() => editorText(page)).toContain('import gleam/int');
  await expect.poll(() => editorText(page)).toContain('int.to_string');

  await page.keyboard.press('ControlOrMeta+Z');
  await expect.poll(() => editorText(page)).not.toContain('import gleam/int');
  expect(await editorText(page)).not.toContain('int.to_string');
  expect(errors).toEqual([]);
});

test('should offer the modules after import and after a slash', async () => {
  const { window: page, errors } = await launchGleam('');

  await typeAtEnd(page, 'import ');
  await expect(suggestion(page, 'gleam/list').first()).toBeVisible({ timeout: 15_000 });
  await page.keyboard.type('gleam/');
  await expect(suggestion(page, 'gleam/dict').first()).toBeVisible();
  expect(errors).toEqual([]);
});

test('should show the type and docs of a function on hover, with a link to its docs that opens in the browser', async ({}, testInfo) => {
  const { app, window: page, errors } = await launchGleam('import gleam/list\nlet names = ["a", "b"]\nlist.reverse(names)');
  await expect(outputLine(page, 3)).toHaveText('["b", "a"]', { timeout: 15_000 });
  await app.evaluate(({ shell }) => {
    shell.openExternal = async (url) => {
      (globalThis as { openedUrl?: string }).openedUrl = url;
    };
  });
  const line = page.getByTestId('code-editor').locator('.view-line').filter({ hasText: 'list.reverse' });
  const hover = page.locator('.monaco-hover').filter({ hasText: 'fn(List(String)) -> List(String)' });

  // The pointer has to move onto the word for the editor to see it rest there.
  await expect(async () => {
    await page.mouse.move(0, 0);
    await line.getByText('reverse').first().hover({ force: true });
    await expect(hover.first()).toBeVisible({ timeout: 2000 });
  }).toPass({ timeout: 15_000 });
  await expect(hover.first()).toContainText('Creates a new list from a given list containing the same elements but in the opposite order');
  await testInfo.attach('hover', { body: await page.screenshot(), contentType: 'image/png' });
  await hover.first().getByText('HexDocs').click();
  await expect.poll(() => app.evaluate(() => (globalThis as { openedUrl?: string }).openedUrl)).toContain('hexdocs.pm');
  expect(errors).toEqual([]);
});

test('should show the signature of the call being typed, with the argument at the cursor marked', async ({}, testInfo) => {
  const { window: page, errors } = await launchGleam('import gleam/int\n');

  await typeAtEnd(page, 'int.add(');
  const signature = page.locator('.parameter-hints-widget.visible');
  await expect(signature).toContainText('int.add(', { timeout: 15_000 });
  await page.keyboard.type('1, ');
  await expect(signature.locator('.parameter.active')).toHaveText(/Int$/);
  await testInfo.attach('signature', { body: await page.screenshot(), contentType: 'image/png' });
  await page.keyboard.type('2');
  await expect(outputLine(page, 2)).toHaveText('3', { timeout: 15_000 });
  // The call is closed: nothing covers the lines below any more.
  await page.keyboard.type(')');
  await expect(signature).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("should show the run's error on hover together with the type", async () => {
  const { window: page, errors } = await launchGleam('import gleam/list\nlist.reverse(1)');
  await expect(outputLine(page, 2).getByTestId('line-error')).toContainText('Type mismatch', { timeout: 15_000 });

  await expect(async () => {
    await page.mouse.move(0, 0);
    await page.getByTestId('code-editor').locator('.view-line').filter({ hasText: 'list.reverse' }).getByText('reverse').first().hover({ force: true });
    await expect(page.locator('.monaco-hover').filter({ hasText: 'Type mismatch' }).filter({ hasText: 'HexDocs' }).first()).toBeVisible({ timeout: 2000 });
  }).toPass({ timeout: 15_000 });
  expect(errors).toEqual([]);
});

test('should start a new line on Enter when the list has only what is typed already', async () => {
  const { window: page, errors } = await launchGleam('');

  await typeAtEnd(page, 'import gleam/list');
  await expect(suggestion(page, 'gleam/list').first()).toBeVisible({ timeout: 15_000 });
  await page.keyboard.press('Enter');
  await page.keyboard.type('1 + 1');

  await expect(outputLine(page, 2)).toHaveText('2', { timeout: 15_000 });
  expect(errors).toEqual([]);
});

/** How far the pane splitter is dragged for code at its narrowest: past the left edge of the window. */
const NARROWEST = 0;

for (const width of ['as it opens', 'at its narrowest'] as const) {
  test(`should keep the list, its docs, types and signatures inside the code, ${width}`, async ({}, testInfo) => {
    // A long line, so each of them opens near the output and has the most reason to reach over it.
    const start = 'let a_rather_long_name_to_the_left = ';
    const { window: page, errors } = await launchGleam(`import gleam/list\n\nlist.fold_until([1, 2], 0, fn(a, _) { list.Stop(a) })\n`);
    const editor = page.getByTestId('code-editor');
    if (width === 'at its narrowest') {
      const splitter = await page.locator('.pane-splitter').first().boundingBox();
      if (!splitter) throw new Error('no splitter between the code and the output');
      const y = splitter.y + splitter.height / 2;
      await page.mouse.move(splitter.x + splitter.width / 2, y);
      await page.mouse.down();
      await page.mouse.move(NARROWEST, y, { steps: 5 });
      await page.mouse.up();
    }
    const code = await editor.evaluate((pane) => ({ left: pane.getBoundingClientRect().left, right: pane.getBoundingClientRect().right }));
    const expectInside = (selector: string): Promise<void> =>
      expect(async () => {
        const boxes = await page.locator(selector).filter({ visible: true }).evaluateAll((parts) => parts.map((part) => ({ left: part.getBoundingClientRect().left, right: part.getBoundingClientRect().right })));
        expect(boxes.length).toBeGreaterThan(0);
        expect(Math.min(...boxes.map(({ left }) => left))).toBeGreaterThanOrEqual(code.left);
        expect(Math.max(...boxes.map(({ right }) => right))).toBeLessThanOrEqual(code.right);
      }).toPass({ timeout: 5000 });

    await expect(async () => {
      await page.mouse.move(0, 0);
      await editor.locator('.view-line').filter({ hasText: 'fold_until' }).getByText('fold_until').first().hover({ force: true });
      await expect(page.locator('.monaco-hover').filter({ hasText: 'ContinueOrStop' }).first()).toBeVisible({ timeout: 2000 });
    }).toPass({ timeout: 15_000 });
    await expectInside('.monaco-hover');
    await testInfo.attach('hover', { body: await page.screenshot(), contentType: 'image/png' });
    await page.mouse.move(0, 0);

    await typeAtEnd(page, `${start}list.`);
    await expect(suggestion(page, 'list.append').first()).toBeVisible({ timeout: 15_000 });
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+I' : 'Control+I');
    await expect(page.locator('.suggest-details').first()).toBeVisible();
    await expectInside('.suggest-widget');
    await expectInside('.suggest-details-container');
    await testInfo.attach('list and docs', { body: await page.screenshot(), contentType: 'image/png' });

    await page.keyboard.press('Escape');
    await page.keyboard.type('fold_until([1, 2], ');
    await expect(page.locator('.parameter-hints-widget.visible')).toBeVisible();
    await expectInside('.parameter-hints-widget');
    await testInfo.attach('signature', { body: await page.screenshot(), contentType: 'image/png' });
    expect(errors).toEqual([]);
  });
}
