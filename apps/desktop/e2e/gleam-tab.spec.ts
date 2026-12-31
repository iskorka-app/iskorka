import { expect, test } from '@playwright/test';
import type { ElectronApplication, Page } from '@playwright/test';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { chooseEnvironment, clickMenuItem, launchApp } from './app.ts';
import type { LaunchedApp } from './app.ts';
import { outputLine, seedProfile } from './elixir.ts';

// Gleam tabs on the JavaScript target: the code compiles with the app's one
// Gleam compiler and runs in a worker, values on their lines. Nothing to
// install: the compiler and the stdlib come with the app.

let launched: LaunchedApp | undefined;
let root: string | undefined;

test.afterEach(async () => {
  await launched?.close();
  launched = undefined;
  if (root) rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  root = undefined;
});

async function launchGleam(code: string, environment = 'gleam-js', settings?: Record<string, unknown>, logpoints?: number[]): Promise<LaunchedApp> {
  const seeded = seedProfile(code, { environment, ...(settings ? { settings } : {}), ...(logpoints ? { logpoints } : {}) });
  root = seeded.root;
  launched = await launchApp({ userDataDirectory: seeded.profile });
  return launched;
}

const runButton = (window: Page) => window.getByTestId('run-button');
/** The app's Gleam compiler process: there while a Gleam tab has a host. */
const gleamCompilers = (app: ElectronApplication): Promise<number> =>
  app.evaluate(({ app: electronApp }) => electronApp.getAppMetrics().filter((metric) => metric.name === 'iskorka-gleam-compiler').length);

async function replaceCode(window: Page, code: string): Promise<void> {
  // The start of the first line: the completion list of the code typed before can cover the middle of the editor.
  await window.getByTestId('code-editor').locator('.view-lines').click({ position: { x: 4, y: 4 } });
  await window.keyboard.press('ControlOrMeta+A');
  await window.keyboard.type(code);
}

test('should run a draft switched to Gleam, with values by line, and start the compiler only for it', async ({}, testInfo) => {
  const { app, window, errors } = await launchGleam('1 + 2', 'node');
  await expect(outputLine(window, 1)).toHaveText('3');
  expect(await gleamCompilers(app)).toBe(0);

  await chooseEnvironment(window, 'JavaScript');
  await expect(window.getByTestId('environment-picker')).toHaveText('Gleam · JavaScript');
  await replaceCode(window, 'import gleam/int\nlet x = int.add(20, 1)\nx * 2');
  await expect(outputLine(window, 3)).toHaveText('42', { timeout: 15_000 });
  await expect(outputLine(window, 2)).toHaveCount(0);
  await expect.poll(() => gleamCompilers(app)).toBe(1);
  await testInfo.attach('gleam draft', { body: await window.screenshot(), contentType: 'image/png' });

  // Back in Node, no Gleam tab is left: the compiler goes.
  await chooseEnvironment(window, 'Node');
  await expect.poll(() => gleamCompilers(app)).toBe(0);
  expect(errors).toEqual([]);
});

test('should run code written without spaces around its arrows and minuses', async () => {
  const { window, errors } = await launchGleam('let x = 2.5\ncase x { 1.0->0.0 y->y-.1.0 }\ncase 1 { 1->"one" _->"other" }\nlet n = 0xF-1\nn');
  await expect(outputLine(window, 2)).toHaveText('1.5', { timeout: 15_000 });
  await expect(outputLine(window, 3)).toHaveText('"one"');
  await expect(outputLine(window, 5)).toHaveText('14');
  expect(errors).toEqual([]);
});

test("should show io.println's output on its line and a compiler error on the line it points at", async () => {
  const { window, errors } = await launchGleam('import gleam/io\nio.println("hello")\n20 + 22');
  await expect(outputLine(window, 2)).toHaveText('hello', { timeout: 15_000 });
  await expect(outputLine(window, 3)).toHaveText('42');

  await replaceCode(window, 'let a = 1\nlet b = a + "x"\nb');
  await expect(outputLine(window, 2).getByTestId('line-error')).toContainText('Type mismatch', { timeout: 15_000 });

  // Code the script parser cannot read gets the compiler's words for it.
  await replaceCode(window, 'let a = 1\nsome = 10');
  await expect(outputLine(window, 2).getByTestId('line-error')).toContainText("There must be a 'let' to bind variable to value");
  expect(errors).toEqual([]);
});

test("should drop the previous environment's output at once, while the new run says nothing", async () => {
  // Found by hand: Gleam pasted into a Node tab fails as JavaScript;
  // switched to Gleam it runs forever, silent, and the JavaScript error
  // stayed on screen and was underlined as Gleam's.
  const { window, errors } = await launchGleam('fn forever(n: Int) -> Int { forever(n + 1) }\nforever(0)', 'node');
  await expect(outputLine(window, 1).getByTestId('line-error')).toContainText('SyntaxError', { timeout: 15_000 });

  await chooseEnvironment(window, 'JavaScript');
  await expect(runButton(window)).toHaveAttribute('data-status', 'running', { timeout: 15_000 });
  await expect(window.getByTestId('line-error')).toHaveCount(0);
  await expect(window.getByTestId('code-editor').locator('.squiggly-error')).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('should stop a Gleam run that never ends, and run the next code', async () => {
  const { app, window, errors } = await launchGleam('fn forever(n) { forever(n + 1) }\nforever(0)');
  await expect(runButton(window)).toHaveAttribute('data-status', 'running', { timeout: 15_000 });
  await clickMenuItem(app, 'stop');
  await expect(runButton(window)).toHaveAttribute('data-status', 'stopped');
  await replaceCode(window, '40 + 2');
  await expect(outputLine(window, 1)).toHaveText('42', { timeout: 15_000 });
  expect(errors).toEqual([]);
});

// Values of a Gleam tab in Gleam's notation, as string.inspect writes them.
const GLEAM_PRELUDE = ['import gleam/dict', 'import gleam/option.{None}', 'pub type User { User(name: String, age: Int) }'];
const GLEAM_VALUES: Array<[code: string, shown: string]> = [
  ['[1, 2, 3]', '[1, 2, 3]'],
  ['#(1, "a")', '#(1, "a")'],
  ['User("Ann", 3)', 'User(name: "Ann", age: 3)'],
  ['Ok(1)', 'Ok(1)'],
  ['None', 'None'],
  ['"ab"', '"ab"'],
  ['dict.from_list([#("a", 1)])', 'dict.from_list([#("a", 1)])'],
  ['<<1, 2>>', '<<1, 2>>'],
  ['True', 'True'],
  ['1.5', '1.5'],
];

test("should write a Gleam tab's values as Gleam does, in the panel, inline and the inspector", async ({}, testInfo) => {
  const code = [...GLEAM_PRELUDE, ...GLEAM_VALUES.map(([line]) => line), 'echo 2 * 4 as "doubled"'].join('\n');
  const { window, errors } = await launchGleam(code, 'gleam-js', { outputMode: 'both' });
  const first = GLEAM_PRELUDE.length + 1;
  for (const [index, [, shown]] of GLEAM_VALUES.entries()) await expect(outputLine(window, first + index)).toHaveText(shown, { timeout: 15_000 });
  // echo shows its label, then the value it hands over.
  await expect(outputLine(window, first + GLEAM_VALUES.length)).toHaveText('doubled 8');
  // Monaco draws the spaces of inline text as no-break spaces.
  await expect(window.getByTestId('code-editor').locator('.inline-value').nth(2)).toHaveText(/^\s*User\(name:\s"Ann",\sage:\s3\)$/);
  await testInfo.attach('gleam values', { body: await window.screenshot(), contentType: 'image/png' });

  await outputLine(window, first + 2).getByTestId('entry').click();
  const inspector = window.getByTestId('value-inspector');
  await expect(inspector.locator('.value-children .value-name')).toHaveText(['name: ', 'age: ']);
  await expect(inspector.locator('.value-children .value-preview')).toHaveText(['"Ann"', '3']);
  await testInfo.attach('gleam inspector', { body: await window.screenshot(), contentType: 'image/png' });
  expect(errors).toEqual([]);
});

async function openFile(app: ElectronApplication, file: string): Promise<void> {
  await app.evaluate(({ dialog }, chosen) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [chosen] });
  }, file);
  await clickMenuItem(app, 'open-file');
}

/** The colour of each word the editor drew, by the word: how the theme coloured its token. */
const tokenColours = (window: Page): Promise<Record<string, string>> =>
  window.getByTestId('code-editor').evaluate((editor) =>
    Object.fromEntries([...editor.querySelectorAll('.view-line span span')].map((span) => [span.textContent?.trim() ?? '', getComputedStyle(span).color])),
  );

// A Gleam tab as the other languages' tabs.
test('should colour Gleam code by its kinds of words', async ({}, testInfo) => {
  const { window, errors } = await launchGleam('let name = "Ann" // greeting\npub type User { User(Int) }\nUser(1)');
  await expect(outputLine(window, 3)).toHaveText('User(1)', { timeout: 15_000 });
  // The rows are drawn plain first, as one word each, and coloured a moment later.
  await expect.poll(async () => (await tokenColours(window))['name']).toBeDefined();
  const colours = await tokenColours(window);
  const plain = colours['name'];
  for (const word of ['let', '"Ann"', '// greeting', 'User', '1']) expect(colours[word], word).not.toBe(plain);
  expect(colours['let']).not.toBe(colours['"Ann"']);
  await testInfo.attach('gleam highlighting', { body: await window.screenshot(), contentType: 'image/png' });
  expect(errors).toEqual([]);
});

test('should open a .gleam file as a Gleam tab that runs only as Gleam, and save it', async () => {
  const { app, window, errors } = await launchGleam('1', 'node');
  const script = path.join(root ?? '', 'project', 'hello.gleam');
  writeFileSync(script, '"hello" <> " world"');
  await openFile(app, script);
  await expect(outputLine(window, 1)).toHaveText('"hello world"', { timeout: 15_000 });
  await window.getByTestId('environment-picker').click();
  await expect(window.getByTestId('environment-picker-list').getByRole('option')).toHaveText([/^JavaScript/, /^BEAM/]);
  await window.keyboard.press('Escape');

  await window.getByTestId('code-editor').locator('.view-lines').click();
  await window.keyboard.press(process.platform === 'darwin' ? 'Meta+ArrowDown' : 'Control+End');
  await window.keyboard.type(' <> "!"');
  await expect(outputLine(window, 1)).toHaveText('"hello world!"');
  await clickMenuItem(app, 'save');
  await expect.poll(() => readFileSync(script, 'utf8')).toBe('"hello" <> " world" <> "!"');
  expect(errors).toEqual([]);
});

test('should show a //? line inside a function and a logpoint line', async () => {
  const code = ['fn double(x) {', '  let y = x * 2 //?', '  y', '}', 'double(4)', 'let z = double(1) + 1', 'z'].join('\n');
  const { window, errors } = await launchGleam(code, 'gleam-js', undefined, [6]);
  // Each call shows its value on the //? line.
  await expect(outputLine(window, 2).getByTestId('entry')).toHaveText(['8', '2'], { timeout: 15_000 });
  await expect(outputLine(window, 5)).toHaveText('8');
  await expect(outputLine(window, 6)).toHaveText('3');
  await expect(outputLine(window, 7)).toHaveText('3');
  await expect(window.getByTestId('code-editor').locator('.logpoint-glyph')).toHaveCount(1);
  expect(errors).toEqual([]);
});

// The compiler's errors and warnings on the tab's lines.
test("should underline the compiler's warnings, but not a script line's unused variable, and explain errors on their lines", async ({}, testInfo) => {
  const { window, errors } = await launchGleam('let unused = 1\nfn f() {\n  let inner = 1\n  Nil\n}\nf()');
  const editor = window.getByTestId('code-editor');
  await expect(editor.locator('.squiggly-warning')).toHaveCount(1, { timeout: 15_000 });
  await testInfo.attach('warning', { body: await window.screenshot(), contentType: 'image/png' });

  await replaceCode(window, 'let x = 1\nfn g() { x }\ng()');
  await expect(outputLine(window, 2).getByTestId('line-error')).toContainText('cannot see `x`', { timeout: 15_000 });
  await expect(editor.locator('.squiggly-error')).toHaveCount(1);

  await replaceCode(window, 'let assert [first] = [1, 2] as "one item"\nfirst');
  await expect(outputLine(window, 1).getByTestId('line-error')).toContainText('one item');
  await outputLine(window, 1).getByTestId('line-error').click();
  await expect(window.getByTestId('value-inspector')).toContainText('Value: [1, 2]');
  expect(errors).toEqual([]);
});

// A compiler that dies is replaced for the open tabs, not only for new ones.
test('should go on compiling after the Gleam compiler process dies', async () => {
  const { app, window, errors } = await launchGleam('1 + 2');
  await expect(outputLine(window, 1)).toHaveText('3', { timeout: 15_000 });
  const killed = await app.evaluate(({ app: electronApp }) => {
    const compiler = electronApp.getAppMetrics().find((metric) => metric.name === 'iskorka-gleam-compiler');
    if (compiler) process.kill(compiler.pid);
    return compiler?.pid;
  });
  expect(typeof killed).toBe('number');
  // A new compiler takes its place at once, for the tab that is open.
  await expect
    .poll(async () => app.evaluate(({ app: electronApp }) => electronApp.getAppMetrics().find((metric) => metric.name === 'iskorka-gleam-compiler')?.pid ?? 0))
    .not.toBe(0);

  await replaceCode(window, '40 + 2');
  await expect(outputLine(window, 1)).toHaveText('42', { timeout: 15_000 });
  expect(errors).toEqual([]);
});
