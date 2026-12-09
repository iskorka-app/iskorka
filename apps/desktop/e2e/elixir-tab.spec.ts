import { expect, test } from '@playwright/test';
import type { ElectronApplication } from '@playwright/test';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { chooseEnvironment, clickMenuItem, launchApp } from './app.ts';
import type { LaunchedApp } from './app.ts';
import { BUILD_TIMEOUT_MS, beamHostCount, elixirInstalled, outputLine, seedProfile } from './elixir.ts';

// Elixir tabs: a draft switched to the BEAM, an .exs file, the compiler's
// warnings, and a tab without Elixir. The tests that run Elixir are skipped
// where it is not installed.

let launched: LaunchedApp | undefined;
let root: string | undefined;

test.afterEach(async () => {
  await launched?.close();
  launched = undefined;
  // A tab's VM halts on its own once the app is gone; on Windows its working folder stays locked until then.
  if (root) rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  root = undefined;
});

function setup(code: string, environment?: string, settings?: Record<string, unknown>): { profile: string; project: string } {
  const seeded = seedProfile(code, { ...(environment ? { environment } : {}), ...(settings ? { settings } : {}) });
  root = seeded.root;
  return seeded;
}

type CopyProbe = typeof globalThis & { copiedText?: string };

async function openFile(app: ElectronApplication, file: string): Promise<void> {
  await app.evaluate(({ dialog }, chosen) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [chosen] });
  }, file);
  await clickMenuItem(app, 'open-file');
}

test('should run a draft switched to Elixir, with values by line', async ({}, testInfo) => {
  test.skip(!elixirInstalled(), 'Elixir is not installed here');
  const { profile } = setup('Enum.map([1, 2, 3], &(&1 * 2))\n"a" <> "b"');
  launched = await launchApp({ userDataDirectory: profile });
  const { window } = launched;
  await chooseEnvironment(window, ['Elixir', 'BEAM']);
  await expect(outputLine(window, 1)).toHaveText('[2, 4, 6]', { timeout: BUILD_TIMEOUT_MS });
  await expect(outputLine(window, 2)).toHaveText('"ab"');
  // The BEAM has no page: no web view under the output and no toggle for one.
  await expect(window.getByTestId('web-view-slot')).toHaveCount(0);
  await expect(window.getByTestId('web-view-toggle')).toHaveCount(0);
  await testInfo.attach('elixir draft', { body: await window.screenshot(), contentType: 'image/png' });

  await window.getByTestId('code-editor').locator('.view-lines').click();
  await window.keyboard.press('ControlOrMeta+A');
  await window.keyboard.type('40 + 2');
  await expect(outputLine(window, 1)).toHaveText('42');
  const stored = JSON.parse(readFileSync(path.join(profile, 'drafts.json'), 'utf8')) as { open: Array<{ environment?: string }> };
  expect(stored.open[0]?.environment).toBe('beam');
  expect(launched.errors).toEqual([]);
});

test('should open an .exs file as an Elixir tab that runs only on the BEAM, and save it', async () => {
  test.skip(!elixirInstalled(), 'Elixir is not installed here');
  const { profile, project } = setup('1');
  const script = path.join(project, 'hello.exs');
  writeFileSync(script, '"hello" <> " world"');
  launched = await launchApp({ userDataDirectory: profile });
  const { app, window } = launched;
  await openFile(app, script);
  await expect(outputLine(window, 1)).toHaveText('"hello world"', { timeout: BUILD_TIMEOUT_MS });
  // A file tab stays with its language's engine: the list offers the BEAM alone.
  await window.getByTestId('environment-picker').click();
  await expect(window.getByTestId('environment-picker-list').getByRole('option')).toHaveText([/^BEAM/]);
  await window.keyboard.press('Escape');

  await window.getByTestId('code-editor').locator('.view-lines').click();
  await window.keyboard.press(process.platform === 'darwin' ? 'Meta+ArrowDown' : 'Control+End');
  await window.keyboard.type(' <> "!"');
  await expect(outputLine(window, 1)).toHaveText('"hello world!"');
  await clickMenuItem(app, 'save');
  await expect.poll(() => readFileSync(script, 'utf8')).toBe('"hello" <> " world" <> "!"');
  expect(launched.errors).toEqual([]);
});

test("should underline the compiler's warnings and a syntax error in an Elixir tab", async ({}, testInfo) => {
  test.skip(!elixirInstalled(), 'Elixir is not installed here');
  const { profile } = setup('x = 5\nFoo.bar()\n:ok', 'beam');
  launched = await launchApp({ userDataDirectory: profile });
  const { window } = launched;
  const editor = window.getByTestId('code-editor');
  await expect(editor.locator('.squiggly-warning').first()).toBeVisible({ timeout: BUILD_TIMEOUT_MS });
  await testInfo.attach('warning', { body: await window.screenshot(), contentType: 'image/png' });

  await editor.locator('.view-lines').click();
  await window.keyboard.press('ControlOrMeta+A');
  await window.keyboard.type('1 +');
  await expect(editor.locator('.squiggly-error').first()).toBeVisible();
  expect(launched.errors).toEqual([]);
});

test('should say in an Elixir tab that Elixir is missing, also for a tab restored at start', async ({}, testInfo) => {
  const { profile } = setup('1 + 1', 'beam');
  launched = await launchApp({ userDataDirectory: profile, extraEnv: { ISKORKA_BEAM_SEARCH_PATH: path.join(root as string, 'nothing-here') } });
  const { window } = launched;
  await expect(window.getByTestId('run-error')).toContainText('Elixir is not installed', { timeout: 30_000 });
  await expect(window.getByTestId('run-error')).toContainText('Settings → Elixir');
  await testInfo.attach('elixir missing in the tab', { body: await window.screenshot(), contentType: 'image/png' });

  // Back to Node, the same tab runs again.
  await chooseEnvironment(window, 'Node');
  await expect(outputLine(window, 1)).toHaveText('2');
  expect(launched.errors).toEqual([]);
});

// Values of an Elixir tab in Elixir's notation.
const ELIXIR_VALUES: Array<[code: string, shown: string | RegExp]> = [
  ['nil', 'nil'],
  [':ok', ':ok'],
  ['{:ok, 1}', '{:ok, 1}'],
  ['%{a: 1, b: "x"}', '%{a: 1, b: "x"}'],
  ['%{"a" => 1}', '%{"a" => 1}'],
  ['URI.parse("https://example.com")', /^%URI\{.*scheme: "https"/],
  ['<<255, 0>>', '<<255, 0>>'],
  ['[1 | 2]', '[1 | 2]'],
  ['~c"hi"', '~c"hi"'],
  ['[a: 1, b: 2]', '[a: 1, b: 2]'],
  ['MapSet.new([1, 2])', 'MapSet.new([1, 2])'],
  ['self()', /^#PID<\d+\.\d+\.\d+>$/],
  ['make_ref()', /^#Reference<[\d.]+>$/],
  ['"text"', '"text"'],
  ['~r/a+/i', '~r/a+/i'],
  ['&String.upcase/1', '&String.upcase/1'],
  ['String', 'String'],
  ['1.5', '1.5'],
];

test('should write the values of an Elixir tab as Elixir does, in the panel, inline and the inspector', async ({}, testInfo) => {
  test.skip(!elixirInstalled(), 'Elixir is not installed here');
  const code = [...ELIXIR_VALUES.map(([line]) => line), 'IO.puts("printed")'].join('\n');
  const { profile } = setup(code, 'beam', { outputMode: 'both' });
  launched = await launchApp({ userDataDirectory: profile });
  const { app, window } = launched;
  for (const [index, [, shown]] of ELIXIR_VALUES.entries()) await expect(outputLine(window, index + 1)).toHaveText(shown, { timeout: BUILD_TIMEOUT_MS });
  // What the code printed is shown as printed, without quotes.
  await expect(outputLine(window, ELIXIR_VALUES.length + 1)).toHaveText('printed');
  // Monaco draws the spaces of inline text as no-break spaces.
  await expect(window.getByTestId('code-editor').locator('.inline-value').nth(2)).toHaveText(/^\s*\{:ok,\s1\}$/);
  await testInfo.attach('elixir values', { body: await window.screenshot(), contentType: 'image/png' });

  // A test must never touch the user's real clipboard.
  await app.evaluate(({ clipboard }) => {
    clipboard.writeText = async (text: string) => {
      (globalThis as CopyProbe).copiedText = text;
    };
  });
  await outputLine(window, 4).getByTestId('entry').click({ button: 'right' });
  await window.getByTestId('entry-menu-copy').click();
  await expect.poll(() => app.evaluate(() => (globalThis as CopyProbe).copiedText)).toBe('%{a: 1, b: "x"}');

  await outputLine(window, 4).getByTestId('entry').click();
  const inspector = window.getByTestId('value-inspector');
  await expect(inspector.locator('.value-children .value-name')).toHaveText(['a: ', 'b: ']);
  await expect(inspector.locator('.value-children .value-preview')).toHaveText(['1', '"x"']);
  await testInfo.attach('elixir inspector', { body: await window.screenshot(), contentType: 'image/png' });
  expect(launched.errors).toEqual([]);
});

// A restored Elixir tab starts its VM when it is first shown: the VMs of
// hidden tabs delayed the active tab's first value.
test('should start the VM of a restored Elixir tab only when it is first shown', async ({}, testInfo) => {
  test.skip(!elixirInstalled(), 'Elixir is not installed here');
  const seeded = seedProfile('1 + 1', { environment: 'beam', moreDrafts: [{ id: 'hidden', code: '1 + 2', environment: 'beam' }] });
  root = seeded.root;
  launched = await launchApp({ userDataDirectory: seeded.profile });
  const { app, window } = launched;
  await expect(outputLine(window, 1)).toHaveText('2', { timeout: BUILD_TIMEOUT_MS });
  // Time for a host the hidden tab would start: there must be none.
  await window.waitForTimeout(1000);
  expect(await beamHostCount(app)).toBe(1);

  await window.getByTestId('draft-tab').nth(1).click();
  await expect(outputLine(window, 1)).toHaveText('3');
  expect(await beamHostCount(app)).toBe(2);
  await testInfo.attach('hidden tab shown', { body: await window.screenshot(), contentType: 'image/png' });
  // Back to the first tab: its VM is still there.
  await window.getByTestId('draft-tab').nth(0).click();
  await expect(outputLine(window, 1)).toHaveText('2');
  expect(await beamHostCount(app)).toBe(2);
  expect(launched.errors).toEqual([]);
});
