import { expect, test } from '@playwright/test';
import type { ElectronApplication, Page } from '@playwright/test';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { chooseEnvironment, clickMenuItem, launchApp } from './app.ts';
import type { LaunchedApp } from './app.ts';
import { BUILD_TIMEOUT_MS, elixirInstalled, outputLine, seedProfile } from './elixir.ts';
import type { SeedOptions } from './elixir.ts';

// Gleam tabs on the BEAM: the code compiles with the app's Gleam compiler
// to Erlang and runs in the Elixir tabs' runner, so it needs Elixir. The
// tests that run it are skipped where Elixir is not installed.

let launched: LaunchedApp | undefined;
let root: string | undefined;

test.afterEach(async () => {
  await launched?.close();
  launched = undefined;
  // A tab's VM halts on its own once the app is gone; on Windows its working folder stays locked until then.
  if (root) rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  root = undefined;
});

const GLEAM_BEAM: readonly ['Gleam', 'BEAM'] = ['Gleam', 'BEAM'];

async function launchGleam(code: string, environment: string, options: Omit<SeedOptions, 'environment'> & { extraEnv?: Record<string, string> } = {}): Promise<LaunchedApp> {
  const { extraEnv, ...seed } = options;
  const seeded = seedProfile(code, { environment, ...seed });
  root = seeded.root;
  launched = await launchApp({ userDataDirectory: seeded.profile, ...(extraEnv ? { extraEnv } : {}) });
  return launched;
}

async function replaceCode(window: Page, code: string): Promise<void> {
  await window.getByTestId('code-editor').locator('.view-lines').click();
  await window.keyboard.press('ControlOrMeta+A');
  await window.keyboard.type(code);
}

async function openFile(app: ElectronApplication, file: string): Promise<void> {
  await app.evaluate(({ dialog }, chosen) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [chosen] });
  }, file);
  await clickMenuItem(app, 'open-file');
}

/** Engine hosts of Gleam tabs on the BEAM: one per tab whose VM has started. */
const gleamBeamHosts = (app: ElectronApplication): Promise<number> =>
  app.evaluate(({ app: electronApp }) => electronApp.getAppMetrics().filter((metric) => metric.name === 'iskorka-engine-gleam-beam').length);

// The same value is written the same on both targets; where only the target
// stores it differently it looks the same too. What differs is
// the value itself: a Float that is whole, and a BitArray of valid UTF-8,
// which the BEAM cannot tell from a String.
const PRELUDE = ['import gleam/dict', 'import gleam/option.{None, Some}', 'import gleam/set', 'pub type User { User(name: String, age: Int) }'];
const VALUES: Array<[code: string, onJavaScript: string, onBeam: string]> = [
  ['[1, 2, 3]', '[1, 2, 3]', '[1, 2, 3]'],
  ['[72, 105]', '[72, 105]', '[72, 105]'],
  ['#(1, "a")', '#(1, "a")', '#(1, "a")'],
  ['User("Ann", 3)', 'User(name: "Ann", age: 3)', 'User(name: "Ann", age: 3)'],
  ['Ok(Some(1))', 'Ok(Some(1))', 'Ok(Some(1))'],
  ['None', 'None', 'None'],
  ['"ab"', '"ab"', '"ab"'],
  ['dict.from_list([#("a", 1)])', 'dict.from_list([#("a", 1)])', 'dict.from_list([#("a", 1)])'],
  ['set.from_list([3])', 'set.from_list([3])', 'set.from_list([3])'],
  ['<<255, 0>>', '<<255, 0>>', '<<255, 0>>'],
  ['True', 'True', 'True'],
  ['1.5', '1.5', '1.5'],
  ['1.0', '1', '1.0'],
  ['<<65, 66>>', '<<65, 66>>', '"AB"'],
];

test('should run a Gleam tab switched to the BEAM, its values written as on JavaScript', async ({}, testInfo) => {
  test.skip(!elixirInstalled(), 'Elixir is not installed here');
  const code = [...PRELUDE, ...VALUES.map(([line]) => line)].join('\n');
  const { window, userDataDirectory, errors } = await launchGleam(code, 'gleam-js');
  const first = PRELUDE.length + 1;
  for (const [index, [, onJavaScript]] of VALUES.entries()) await expect(outputLine(window, first + index)).toHaveText(onJavaScript, { timeout: 15_000 });
  await testInfo.attach('values on JavaScript', { body: await window.screenshot(), contentType: 'image/png' });

  await chooseEnvironment(window, GLEAM_BEAM);
  await expect(window.getByTestId('environment-picker')).toHaveText('Gleam · BEAM');
  await expect(outputLine(window, first + VALUES.length - 1)).toHaveText(VALUES.at(-1)?.[2] ?? '', { timeout: BUILD_TIMEOUT_MS });
  for (const [index, [, , onBeam]] of VALUES.entries()) await expect(outputLine(window, first + index)).toHaveText(onBeam);
  await testInfo.attach('values on the BEAM', { body: await window.screenshot(), contentType: 'image/png' });

  // The inspector names a record's fields on the BEAM as well.
  await outputLine(window, first + 3).getByTestId('entry').click();
  const inspector = window.getByTestId('value-inspector');
  await expect(inspector.locator('.value-children .value-name')).toHaveText(['name: ', 'age: ']);
  const stored = JSON.parse(readFileSync(path.join(userDataDirectory, 'drafts.json'), 'utf8')) as { open: Array<{ environment?: string }>; gleamEnvironment?: string };
  expect(stored.open[0]?.environment).toBe('gleam-beam');
  expect(stored.gleamEnvironment).toBe('gleam-beam');
  expect(errors).toEqual([]);
});

test('should run processes of gleam_erlang and show what a process prints', async ({}, testInfo) => {
  test.skip(!elixirInstalled(), 'Elixir is not installed here');
  const code = [
    'import gleam/erlang/process',
    'import gleam/io',
    'let subject = process.new_subject()',
    'process.spawn(fn() {',
    '  io.println("from the child")',
    '  process.send(subject, 42)',
    '})',
    'process.receive(subject, 1000)',
  ].join('\n');
  const { window, errors } = await launchGleam(code, 'gleam-beam');
  await expect(outputLine(window, 8)).toHaveText('Ok(42)', { timeout: BUILD_TIMEOUT_MS });
  // A process has no line of its own: its output is the tab's, without one,
  // under a quiet name that says so.
  const lineless = window.getByRole('region', { name: 'Output without a line' });
  await expect(lineless.getByTestId('unattributed-entry')).toHaveText('from the child');
  await expect(lineless.locator('.output-unattributed-header')).toHaveText('Output without a line');
  await testInfo.attach('processes', { body: await window.screenshot(), contentType: 'image/png' });
  expect(errors).toEqual([]);
});

test("should drop a Node tab's error at once when it switches to Gleam on the BEAM and runs silent", async () => {
  // Found by hand: Gleam pasted into a Node tab, then the tab switched to
  // Gleam · BEAM, where it runs forever and says nothing.
  test.skip(!elixirInstalled(), 'Elixir is not installed here');
  const { window, errors } = await launchGleam('fn forever(n: Int) -> Int { forever(n + 1) }\nforever(0)', 'node');
  await expect(outputLine(window, 1).getByTestId('line-error')).toContainText('SyntaxError', { timeout: 15_000 });

  await chooseEnvironment(window, GLEAM_BEAM);
  await expect(window.getByTestId('run-button')).toHaveAttribute('data-status', 'running', { timeout: BUILD_TIMEOUT_MS });
  await expect(window.getByTestId('line-error')).toHaveCount(0);
  await expect(window.getByTestId('code-editor').locator('.squiggly-error')).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('should stop a Gleam run on the BEAM that never ends, and run the next code', async () => {
  test.skip(!elixirInstalled(), 'Elixir is not installed here');
  const { app, window, errors } = await launchGleam('1 + 1', 'gleam-beam');
  await expect(outputLine(window, 1)).toHaveText('2', { timeout: BUILD_TIMEOUT_MS });
  await replaceCode(window, 'fn spin(n: Int) -> Int { spin(n + 1) }\nspin(0)');
  const runButton = window.getByTestId('run-button');
  await expect(runButton).toHaveAttribute('data-status', 'running', { timeout: 15_000 });
  await clickMenuItem(app, 'stop');
  await expect(runButton).toHaveAttribute('data-status', 'stopped');
  await replaceCode(window, '40 + 2');
  await expect(outputLine(window, 1)).toHaveText('42', { timeout: 15_000 });
  expect(errors).toEqual([]);
});

test('should say in a Gleam tab on the BEAM that Elixir is missing, as an Elixir tab does', async ({}, testInfo) => {
  const { window, errors } = await launchGleam('1 + 1', 'gleam-beam', { extraEnv: { ISKORKA_BEAM_SEARCH_PATH: 'nothing-here' } });
  await expect(window.getByTestId('run-error')).toContainText('Elixir is not installed', { timeout: 30_000 });
  await testInfo.attach('elixir missing in a gleam tab', { body: await window.screenshot(), contentType: 'image/png' });

  // On JavaScript the same tab runs without it.
  await chooseEnvironment(window, 'JavaScript');
  await expect(outputLine(window, 1)).toHaveText('2', { timeout: 15_000 });
  expect(errors).toEqual([]);
});

test("should point code of one target's externals to the other target, both ways", async ({}, testInfo) => {
  test.skip(!elixirInstalled(), 'Elixir is not installed here');
  const erlangOnly = '@external(erlang, "lists", "reverse")\nfn reverse(xs: List(a)) -> List(a)\nreverse([1, 2])';
  const { window, errors } = await launchGleam(erlangOnly, 'gleam-js');
  await expect(outputLine(window, 3).getByTestId('line-error')).toContainText('switch the tab to Gleam · BEAM', { timeout: 15_000 });
  await testInfo.attach('erlang external on javascript', { body: await window.screenshot(), contentType: 'image/png' });

  await chooseEnvironment(window, GLEAM_BEAM);
  await expect(outputLine(window, 3)).toHaveText('[2, 1]', { timeout: BUILD_TIMEOUT_MS });

  await replaceCode(window, '@external(javascript, "./x.mjs", "f")\nfn f() -> Int\nf()');
  await expect(outputLine(window, 3).getByTestId('line-error')).toContainText('switch the tab to Gleam · JavaScript', { timeout: 15_000 });
  await testInfo.attach('javascript external on the beam', { body: await window.screenshot(), contentType: 'image/png' });
  expect(errors).toEqual([]);
});

test('should open a .gleam file on the Gleam target chosen last, after its tab is closed', async () => {
  test.skip(!elixirInstalled(), 'Elixir is not installed here');
  const { app, window, errors } = await launchGleam('1 + 1', 'gleam-js');
  await expect(outputLine(window, 1)).toHaveText('2', { timeout: 15_000 });
  await chooseEnvironment(window, GLEAM_BEAM);
  await expect(outputLine(window, 1)).toHaveText('2', { timeout: BUILD_TIMEOUT_MS });
  // Closing the tab that chose it does not forget the choice.
  await clickMenuItem(app, 'close-draft');

  const script = path.join(root ?? '', 'project', 'big.gleam');
  writeFileSync(script, 'import gleam/int\nint.product([99999999999, 99999999999])');
  await openFile(app, script);
  await expect(window.getByTestId('environment-picker')).toHaveText('Gleam · BEAM');
  // Exact on the BEAM; a JS number would have rounded it.
  await expect(outputLine(window, 2)).toHaveText('9999999999800000000001', { timeout: 15_000 });
  expect(errors).toEqual([]);
});

test('should start the VM of a restored Gleam tab on the BEAM only when it is first shown', async () => {
  test.skip(!elixirInstalled(), 'Elixir is not installed here');
  const { app, window, errors } = await launchGleam('1 + 1', 'node', { moreDrafts: [{ id: 'hidden', code: '1 + 2', environment: 'gleam-beam' }] });
  await expect(outputLine(window, 1)).toHaveText('2', { timeout: 15_000 });
  // Time for a host the hidden tab would start: there must be none.
  await window.waitForTimeout(1000);
  expect(await gleamBeamHosts(app)).toBe(0);

  await window.getByTestId('draft-tab').nth(1).click();
  await expect(outputLine(window, 1)).toHaveText('3', { timeout: BUILD_TIMEOUT_MS });
  expect(await gleamBeamHosts(app)).toBe(1);
  expect(errors).toEqual([]);
});
