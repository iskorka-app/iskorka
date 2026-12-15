import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { rmSync } from 'node:fs';

import { clickMenuItem, launchApp, openSettings } from './app.ts';
import type { LaunchedApp } from './app.ts';
import { BUILD_TIMEOUT_MS, elixirInstalled, outputLine, seedProfile } from './elixir.ts';
import type { SeedOptions } from './elixir.ts';

// What the BEAM runner does, in an Elixir tab.
// The code is the runner's own contract tests', so a failure here is the
// app's wiring. Skipped where Elixir is not installed.

let launched: LaunchedApp | undefined;
let root: string | undefined;

test.beforeEach(() => {
  test.skip(!elixirInstalled(), 'Elixir is not installed here');
});

test.afterEach(async () => {
  await launched?.close();
  launched = undefined;
  // A tab's VM halts on its own once the app is gone; on Windows its working folder stays locked until then.
  if (root) rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  root = undefined;
});

async function launchElixir(code: string, options: SeedOptions = {}): Promise<LaunchedApp> {
  const seeded = seedProfile(code, { environment: 'beam', ...options });
  root = seeded.root;
  launched = await launchApp({ userDataDirectory: seeded.profile });
  return launched;
}

const inspector = (window: Page) => window.getByTestId('value-inspector');
/** A tree node by its `name: ` prefix; the first match is the shallowest. */
const treeNode = (window: Page, name: string) => inspector(window).locator(`[data-testid="value-node"][data-name="${name}: "]`).first();
const outputPane = (window: Page) => window.getByTestId('output-pane');

async function replaceCode(window: Page, code: string): Promise<void> {
  await window.getByTestId('code-editor').locator('.view-lines').click();
  await window.keyboard.press('ControlOrMeta+A');
  await window.keyboard.type(code);
}

test('should write what IO.inspect and dbg show as values and what IO.puts prints as text', async () => {
  const { window, errors } = await launchElixir('IO.inspect("hello")\nIO.puts("hello")\nIO.inspect("hello", label: "greeting")\nx = "a"\ndbg(x <> "b")');
  await expect(outputLine(window, 1)).toHaveText('"hello"', { timeout: BUILD_TIMEOUT_MS });
  await expect(outputLine(window, 2)).toHaveText('hello');
  await expect(outputLine(window, 3)).toHaveText('greeting: "hello"');
  await expect(outputLine(window, 5)).toHaveText('x <> "b" #=> "ab"');
  expect(errors).toEqual([]);
});

test('should show a #? line and logpoint lines, and set a logpoint from the menu', async ({}, testInfo) => {
  // The one-line form: Elixir has no inline `/*?*/`.
  const code = 'x = Enum.sum([1, 2]) #?\nx + 1\nEnum.map([1, 2, 3], fn n ->\n  n * 10\nend)';
  const { app, window, errors } = await launchElixir(code, { logpoints: [4] });
  await expect(outputLine(window, 1)).toHaveText('3', { timeout: BUILD_TIMEOUT_MS });
  await expect(outputLine(window, 2)).toHaveText('4');
  // A logpoint inside the fn shows each call.
  await expect(outputLine(window, 4).getByTestId('entry')).toHaveText(['10', '20', '30']);
  await expect(window.getByTestId('code-editor').locator('.logpoint-glyph')).toHaveCount(1);
  await testInfo.attach('#? and logpoints', { body: await window.screenshot(), contentType: 'image/png' });

  await window.getByTestId('code-editor').locator('.view-line').nth(1).click();
  await clickMenuItem(app, 'toggle-logpoint');
  await expect(window.getByTestId('code-editor').locator('.logpoint-glyph')).toHaveCount(2);
  await expect(outputLine(window, 2)).toHaveText('4');
  expect(errors).toEqual([]);
});

test('should put IO, Logger and dbg output on its line with its level', async () => {
  const code = 'require Logger\nLogger.info("top level")\nLogger.warning("careful")\nIO.puts(:stderr, "oops")\ndbg(1 + 1)';
  const { window, errors } = await launchElixir(code);
  const entry = (line: number) => outputLine(window, line).getByTestId('entry');
  await expect(entry(2)).toHaveText('top level', { timeout: BUILD_TIMEOUT_MS });
  await expect(entry(2)).toHaveClass(/entry-level-info/);
  await expect(entry(3)).toHaveText('careful');
  await expect(entry(3)).toHaveClass(/entry-level-warn/);
  await expect(entry(4)).toHaveText('oops');
  await expect(entry(4)).toHaveClass(/entry-level-error/);
  await expect(entry(5)).toHaveText('1 + 1 #=> 2');
  await expect(entry(5)).toHaveClass(/entry-level-debug/);
  expect(errors).toEqual([]);
});

test('should show an error on the line of the tab code it came from', async () => {
  const { window, errors } = await launchElixir('defmodule Boom do\n  def go(x), do: 1 / x\nend\n:before\nBoom.go(0)');
  await expect(outputLine(window, 4)).toHaveText(':before', { timeout: BUILD_TIMEOUT_MS });
  // Raised in a function the last line called: the line of the function's own code.
  await expect(outputLine(window, 2).getByTestId('line-error')).toHaveText('ArithmeticError: bad argument in arithmetic expression');
  await expect(outputPane(window)).toHaveAttribute('data-run-status', 'failed');

  await replaceCode(window, ':ok\nraise "boom"');
  await expect(outputLine(window, 2).getByTestId('line-error')).toHaveText('RuntimeError: boom');
  expect(errors).toEqual([]);
});

test('should open an error with the stack of the tab code in the inspector', async () => {
  const { window, errors } = await launchElixir('defmodule Boom do\n  def go(x), do: 1 / x\nend\nBoom.go(0)');
  const lineError = outputLine(window, 2).getByTestId('line-error');
  await expect(lineError).toHaveText('ArithmeticError: bad argument in arithmetic expression', { timeout: BUILD_TIMEOUT_MS });

  await lineError.click();
  await expect(inspector(window).getByTestId('inspected-error')).toContainText('ArithmeticError: bad argument in arithmetic expression');
  await expect(inspector(window).getByTestId('inspected-error-stack')).toContainText('Boom.go/1');
  expect(errors).toEqual([]);
});

test('should load the rest of a long list and nested values from the VM on demand', async ({}, testInfo) => {
  const { window, errors } = await launchElixir('Enum.to_list(1..250)\n%{a: %{b: %{c: %{d: 1}}}}');
  await expect(outputLine(window, 1)).toContainText('…150 more', { timeout: BUILD_TIMEOUT_MS });
  await outputLine(window, 1).getByTestId('entry').click();
  const nodes = inspector(window).getByTestId('value-node');
  await expect(nodes).toHaveCount(101);
  await expect(inspector(window).getByTestId('value-more')).toHaveText('Show 100 more of 150');
  await inspector(window).getByTestId('value-more').click();
  await expect(nodes).toHaveCount(201);
  await expect(treeNode(window, '199')).toContainText('200');
  await testInfo.attach('long list', { body: await window.screenshot(), contentType: 'image/png' });

  await expect(outputLine(window, 2)).toHaveText('%{a: %{b: %{…}}}');
  await outputLine(window, 2).getByTestId('entry').click();
  await treeNode(window, 'a').getByTestId('value-node-toggle').first().click();
  await treeNode(window, 'b').getByTestId('value-node-toggle').first().click();
  // c is past the preview: its children come from the VM by handle.
  await treeNode(window, 'c').getByTestId('value-node-toggle').first().click();
  await expect(treeNode(window, 'd')).toContainText('d: 1');
  expect(errors).toEqual([]);
});

test('should say a value is gone once its VM was replaced', async () => {
  const { window } = await launchElixir('%{deep: %{x: %{y: 1}}}');
  await expect(outputLine(window, 1)).toHaveText('%{deep: %{x: %{…}}}', { timeout: BUILD_TIMEOUT_MS });
  await outputLine(window, 1).getByTestId('entry').click();
  await treeNode(window, 'deep').getByTestId('value-node-toggle').first().click();

  // A syntax error keeps the old entries, dimmed, but their run is replaced.
  await window.getByTestId('code-editor').locator('.view-lines').click();
  await window.keyboard.press('End');
  await window.keyboard.type(' +');
  await expect(outputPane(window).locator('.output')).toHaveAttribute('data-stale', 'true');
  await treeNode(window, 'x').getByTestId('value-node-toggle').first().click();
  await expect(treeNode(window, 'x').getByTestId('value-node-message')).toHaveText('The values of this run are gone: a newer run replaced it.');
});

test('should stop a run that never ends and run the next code at once', async () => {
  const { app, window, errors } = await launchElixir(':started\nProcess.sleep(:infinity)');
  await expect(outputLine(window, 1)).toHaveText(':started', { timeout: BUILD_TIMEOUT_MS });
  await expect(outputPane(window)).toHaveAttribute('data-run-status', 'running');
  await clickMenuItem(app, 'stop');
  await expect(outputPane(window)).toHaveAttribute('data-run-status', 'stopped');

  await replaceCode(window, '40 + 2');
  await expect(outputLine(window, 1)).toHaveText('42');
  await expect(outputPane(window)).toHaveAttribute('data-run-status', 'completed');
  expect(errors).toEqual([]);
});

test('should show what processes of a run print after the run answered', async () => {
  const code = 'spawn(fn ->\n  Process.sleep(1500)\n  IO.puts("later")\nend)\n:ok';
  const { window, errors } = await launchElixir(code);
  await expect(outputLine(window, 5)).toHaveText(':ok', { timeout: BUILD_TIMEOUT_MS });
  await expect(outputPane(window)).toHaveAttribute('data-run-status', 'completed');
  await expect(outputLine(window, 3)).toHaveCount(0);
  await expect(outputLine(window, 3)).toHaveText('later');
  await expect(outputPane(window)).toHaveAttribute('data-run-status', 'completed');
  expect(errors).toEqual([]);
});

test('should say in the settings that the loop guard is for JavaScript tabs only', async ({}, testInfo) => {
  const { app, window } = await launchElixir(':ok');
  await openSettings(app, window, 'run');
  await expect(window.getByTestId('loop-guard-scope')).toContainText('An Elixir tab has no loop guard');
  // The note wraps inside the dialog rather than widening the grid of limits.
  const dialog = await window.getByTestId('settings').boundingBox();
  const note = await window.getByTestId('loop-guard-scope').boundingBox();
  const limit = await window.getByTestId('loop-guard-time').boundingBox();
  expect(dialog && note && limit && note.x + note.width <= dialog.x + dialog.width && limit.x + limit.width <= dialog.x + dialog.width).toBe(true);
  await testInfo.attach('loop guard settings', { body: await window.screenshot(), contentType: 'image/png' });
});

test('should keep the lines below a wait stale, with the pill, while an Elixir run goes', async ({}, testInfo) => {
  const code = (x: number): string => `x = ${x}\nx * 2\nProcess.sleep(3000)\nx + 1`;
  const { window, errors } = await launchElixir(code(1));
  await expect(outputLine(window, 4)).toHaveText('2', { timeout: BUILD_TIMEOUT_MS });

  await replaceCode(window, code(5));
  await expect(outputLine(window, 2)).toHaveText('10', { timeout: 10_000 });
  await expect(outputLine(window, 4)).toHaveText('2');
  await expect(outputLine(window, 4)).toHaveClass(/output-stale/);
  await expect(window.getByTestId('run-pill')).toContainText('Previous run · running');
  await testInfo.attach('elixir-stale', { body: await window.screenshot(), contentType: 'image/png' });

  await expect(outputLine(window, 4)).toHaveText('6', { timeout: 10_000 });
  await expect(outputLine(window, 4)).not.toHaveClass(/output-stale/);
  await expect(window.getByTestId('run-pill')).toHaveCount(0);
  expect(errors).toEqual([]);
});
