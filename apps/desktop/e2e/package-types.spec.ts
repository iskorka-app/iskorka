import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';

import { startLocalRegistry } from '@iskorka/engine-js/testing/local-registry';
import type { FixturePackage, LocalRegistry } from '@iskorka/engine-js/testing/local-registry';

import { launchApp } from './app.ts';
import type { LaunchedApp } from './app.ts';

// Typings of installed packages in the editor: a package's own declarations
// or the @types package installed with it, and a marker on the import of a
// package that is nowhere. The page is `page`: inside evaluate, `window` is
// the app's own window.

let launched: LaunchedApp | undefined;
let registry: LocalRegistry | undefined;

test.afterEach(async () => {
  await launched?.close();
  launched = undefined;
  await registry?.close();
  registry = undefined;
});

const FIXTURES: FixturePackage[] = [
  {
    name: 'typed-chunk',
    version: '1.0.0',
    manifest: { type: 'module', exports: { '.': { types: './index.d.ts', default: './index.js' } } },
    files: {
      'index.js': 'export function chunk(list, size) { const out = []; for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size)); return out; }\n',
      'index.d.ts': '/** Splits a list into chunks. */\nexport declare function chunk<T>(list: T[], size: number): T[][];\n',
    },
  },
  { name: 'js-only', version: '1.0.0', manifest: { main: 'index.js' }, files: { 'index.js': "exports.greet = (name) => 'hi ' + name;\n" } },
  { name: '@types/js-only', version: '1.0.0', manifest: { types: 'index.d.ts' }, files: { 'index.d.ts': 'export declare function greet(name: string): string;\n' } },
  // Shaped like `ms`: a CommonJS function whose typings say `export =`.
  { name: 'export-eq', version: '1.0.0', manifest: { main: 'index.js' }, files: { 'index.js': 'module.exports = (text) => text.length * 1000;\n' } },
  {
    name: '@types/export-eq',
    version: '1.0.0',
    manifest: { types: 'index.d.ts' },
    files: { 'index.d.ts': 'declare function ms(text: string): number;\nexport = ms;\n' },
  },
];

async function start(): Promise<LaunchedApp> {
  registry = await startLocalRegistry(FIXTURES);
  launched = await launchApp({ npmrc: `registry=${registry.url}\n` });
  return launched;
}

async function typeLines(page: Page, lines: string[]): Promise<void> {
  await page.getByTestId('code-editor').locator('.view-lines').click();
  for (const [index, line] of lines.entries()) {
    if (index > 0) await page.keyboard.press('Enter');
    await page.keyboard.type(line);
  }
}

// Monaco keeps line elements in no particular DOM order: find a line by its text.
const codeLine = (page: Page, text: string) => page.getByTestId('code-editor').locator('.view-line', { hasText: text });
const squiggles = (page: Page) => page.getByTestId('code-editor').locator('.squiggly-error');

/**
 * The hover of a word in the code, opened by resting the pointer on it as a
 * reader would. Typings arrive a moment after typing stops, and an open hover
 * does not refresh, so the reader moves away and rests on it again.
 */
async function hoverText(page: Page, lineText: string, word: string, expected: RegExp | string): Promise<void> {
  await expect(async () => {
    await page.mouse.move(0, 0);
    await codeLine(page, lineText).getByText(word, { exact: false }).first().hover({ force: true });
    await expect(page.locator('.monaco-hover').filter({ hasText: expected }).first()).toBeVisible({ timeout: 2000 });
  }).toPass({ timeout: 15_000 });
}

test("should show the signature of an installed package's function", async () => {
  const { window: page, errors } = await start();
  await page.evaluate(() => window.iskorka.installPackages(['typed-chunk']));
  await typeLines(page, ["import { chunk } from 'typed-chunk'", 'chunk([1, 2, 3], 2)']);
  await hoverText(page, 'chunk([1, 2, 3], 2)', 'chunk', /chunk<number>\(list: number\[\], size: number\): number\[\]\[\]/);
  await expect(page.locator('.monaco-hover').filter({ hasText: 'Splits a list into chunks.' }).first()).toBeVisible();
  await expect(squiggles(page)).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('should install the @types package of a package without typings and use it', async () => {
  const { window: page } = await start();
  await page.getByTestId('activity-packages').click();
  await page.getByTestId('packages-search').fill('js-only');
  await page.locator('[data-testid="package-result"][data-name="js-only"]').getByTestId('package-install').click();
  const row = page.locator('[data-testid="package-installed"][data-name="js-only"]');
  await expect(row.getByTestId('package-typings')).toBeVisible();
  await expect(page.locator('[data-testid="package-installed"][data-name="@types/js-only"]')).toHaveCount(0);

  await typeLines(page, ["const { greet } = require('js-only')", "greet('Ann')"]);
  await expect(page.locator('[data-testid="output-line"][data-line="2"]')).toHaveText('hi Ann');
  await typeLines(page, ['', "import { greet as hello } from 'js-only'", "hello('Bo')"]);
  await hoverText(page, "hello('Bo')", 'hello', /hello\(name: string\): string/);
});

// Node gives a CommonJS package's module.exports as the default import, so the
// editor must not underline that import when the typings say `export =`.
test('should take a default import of a package whose typings say export =', async () => {
  const { window: page } = await start();
  await page.evaluate(() => window.iskorka.installPackages(['export-eq', '@types/export-eq']));
  await typeLines(page, ["import ms from 'export-eq'", "ms('2 days')", 'ms(42)']);
  await expect(page.locator('[data-testid="output-line"][data-line="2"]')).toHaveText('6000');
  // The wrong argument is underlined only once the typings are in: from then on the import is checked too.
  await hoverText(page, 'ms(42)', '42', "Argument of type 'number' is not assignable to parameter of type 'string'.");
  await expect(squiggles(page)).toHaveCount(1);
});

test('should mark the import of a package that is nowhere, until it is installed', async () => {
  const { window: page } = await start();
  await typeLines(page, ["import { chunk } from 'typed-chunk'", 'chunk([1], 1)']);
  // The editor's marker on the import, and the run's error on the same line.
  await expect(squiggles(page)).not.toHaveCount(0, { timeout: 10_000 });
  await hoverText(page, "from 'typed-chunk'", "'typed-chunk'", "Cannot find package 'typed-chunk'. Install it in the Packages panel.");

  // The install also runs the draft again, so the run's error goes too.
  await page.evaluate(() => window.iskorka.installPackages(['typed-chunk']));
  await expect(squiggles(page)).toHaveCount(0, { timeout: 10_000 });
  await expect(page.locator('[data-testid="output-line"][data-line="2"]')).toHaveText('[[1]]');

  await page.evaluate(() => window.iskorka.removePackages(['typed-chunk']));
  await hoverText(page, "from 'typed-chunk'", "'typed-chunk'", "Cannot find package 'typed-chunk'. Install it in the Packages panel.");
});

test('should not mark a Node module imported without node: as a package to install', async () => {
  const { window: page, errors } = await start();
  await typeLines(page, ["import { sep } from 'path'", "import { readFile } from 'fs/promises'", "import { chunk } from 'typed-chunk'", 'sep.length']);
  // The marker of the missing package shows that the imports have been checked.
  await hoverText(page, "from 'typed-chunk'", "'typed-chunk'", "Cannot find package 'typed-chunk'. Install it in the Packages panel.");
  await page.mouse.move(0, 0);
  await codeLine(page, "from 'path'").getByText("'path'").first().hover({ force: true });
  await page.waitForTimeout(1000);
  await expect(page.locator('.monaco-hover').filter({ hasText: 'Cannot find package' })).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('should show the parameters of an installed package function while its call is typed', async () => {
  const { window: page } = await start();
  await page.evaluate(() => window.iskorka.installPackages(['typed-chunk']));
  await typeLines(page, ["import { chunk } from 'typed-chunk'"]);
  // Typings arrive a moment after typing stops; the parameter hints open on '('.
  await expect(async () => {
    await page.keyboard.press('Escape');
    await page.keyboard.press('Enter');
    await page.keyboard.type('chunk(');
    const hints = page.locator('.parameter-hints-widget');
    // TypeScript shows T as it infers it so far: chunk(list: unknown[], size: number).
    await expect(hints).toContainText(/chunk\(list: \w+\[\], size: number\)/, { timeout: 2000 });
    await expect(hints).toContainText('Splits a list into chunks.');
  }).toPass({ timeout: 15_000 });
});
