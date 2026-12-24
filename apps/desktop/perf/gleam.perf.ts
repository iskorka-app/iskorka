import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { rmSync } from 'node:fs';
import { performance } from 'node:perf_hooks';

import { createPerfRecorder } from '@iskorka/perf-kit';

import { launchApp } from '../e2e/app.ts';
import type { LaunchedApp } from '../e2e/app.ts';
import { installOutputProbe, measureEditToRender, privateMemoryMiB, seedProfile } from './probes.ts';
import type { SeedDraft } from './probes.ts';
import { APP_PERF_RUN, RUN_ID_ENV } from './run.ts';

// Gleam tabs: one compiler for the app, each run parsed, wrapped, compiled
// (~2 ms) and run in a fresh worker. Nothing to install, so these run
// everywhere.
const perf = { record: createPerfRecorder(APP_PERF_RUN, process.env[RUN_ID_ENV] ?? 'unnamed-run') };
// Monaco moves the cursor to the end of the document with Cmd+Down on macOS and Ctrl+End elsewhere.
const DOCUMENT_END_KEY = process.platform === 'darwin' ? 'Meta+ArrowDown' : 'Control+End';

const EDIT_SAMPLES = 5;
const COMPLETION_SAMPLES = 10;
const STARTUP_REPETITIONS = 3;
/** Edits for the compiler's memory: as many runs as a few minutes of typing. */
const MEMORY_EDITS = 100;
const FIRST_VALUE_TIMEOUT_MS = 30_000;

let launched: LaunchedApp | undefined;
let folders: string[] = [];

test.afterEach(async () => {
  await closeApp();
  for (const folder of folders) rmSync(folder, { recursive: true, force: true });
  folders = [];
});

async function closeApp(): Promise<void> {
  await launched?.close();
  launched = undefined;
}

const outputLine = (page: Page, line: number) => page.locator(`[data-testid="output-line"][data-line="${line}"]`);

const gleamDrafts = (count: number, code: string): SeedDraft[] => Array.from({ length: count }, (_, index) => ({ id: `gleam-${index}`, code, environment: 'gleam-js' }));

function seedGleam(drafts: SeedDraft[]): string {
  const profile = seedProfile(drafts);
  folders.push(profile);
  return profile;
}

async function launchIn(profile: string): Promise<LaunchedApp> {
  launched = await launchApp({ userDataDirectory: profile });
  return launched;
}

/** As the Elixir and JS snippets: half the lines bind, half show a value. */
const snippet = (lineCount: number): string =>
  Array.from({ length: lineCount / 2 }, (_, index) => `let v${index + 1} = ${index + 1} * 55\nv${index + 1} + 1`).join('\n');

/** Private memory of the app's Gleam compiler process. */
async function compilerMemoryMiB(current: LaunchedApp): Promise<number[]> {
  const compilers = await current.app.evaluate(({ app: electronApp }) =>
    electronApp
      .getAppMetrics()
      .filter((metric) => metric.name === 'iskorka-gleam-compiler')
      .map((metric) => ({ pid: metric.pid, kib: metric.memory.workingSetSize })),
  );
  return compilers.map((compiler) => privateMemoryMiB(compiler.pid, compiler.kib));
}

test('Gleam tab, start to first value', async () => {
  // The first value of a launch waits for the compiler process: load, warm-up compile, then the run.
  const profile = seedGleam(gleamDrafts(1, '1 + 2'));
  const firstValues: number[] = [];
  for (let repetition = 0; repetition < STARTUP_REPETITIONS; repetition += 1) {
    const startedAt = performance.now();
    const { window } = await launchIn(profile);
    await expect(outputLine(window, 1)).toHaveText('3', { timeout: FIRST_VALUE_TIMEOUT_MS });
    firstValues.push(performance.now() - startedAt);
    await closeApp();
  }
  perf.record({ name: 'Gleam tab, start to first value', unit: 'ms', samples: firstValues, budget: 3000 });
});

for (const lineCount of [20, 300]) {
  test(`edit to value on a ${lineCount}-line Gleam tab`, async () => {
    const { window } = await launchIn(seedGleam(gleamDrafts(1, snippet(lineCount))));
    const last = lineCount / 2;
    const value = 55 * last;
    await expect(outputLine(window, lineCount)).toHaveText(String(value + 1), { timeout: FIRST_VALUE_TIMEOUT_MS });
    await installOutputProbe(window);
    await window.getByTestId('code-editor').locator('.view-lines').click();
    await window.keyboard.press(DOCUMENT_END_KEY);
    const samples: number[] = [];
    let added = 1;
    for (let sample = 0; sample < EDIT_SAMPLES; sample += 1) {
      // `v150 + 1` becomes `v150 + 10`, `+ 100`, …
      added *= 10;
      samples.push(await measureEditToRender(window, lineCount, String(value + added), 'exact', () => window.keyboard.type('0')));
    }
    perf.record({ name: `edit to value, ${lineCount}-line Gleam tab`, unit: 'ms', samples, budget: 100 });
  });
}

/** From the key that asks for names to the list on screen, on the page's own clock. */
async function measureKeyToList(page: Page, key: string): Promise<number> {
  await page.evaluate(() => {
    const probe = window as Window & { keyToList?: Promise<number> };
    probe.keyToList = new Promise((resolve) => {
      window.addEventListener(
        'keydown',
        () => {
          const pressedAt = performance.now();
          const look = (): void => {
            if (document.querySelector('.suggest-widget.visible .monaco-list-row')) resolve(performance.now() - pressedAt);
            else requestAnimationFrame(look);
          };
          requestAnimationFrame(look);
        },
        { capture: true, once: true },
      );
    });
  });
  await page.keyboard.press(key);
  return page.evaluate(() => (window as Window & { keyToList?: Promise<number> }).keyToList ?? Promise.reject(new Error('no key was pressed')));
}

// `list.` answers with one module's names, a bare letter with every name of
// every module: the longest list there is. The first request also starts the
// language server, so it is a measure of its own. Most of the time is the
// editor's: the request takes 12 ms after the dot and 26 ms for a letter, and
// a JS tab's list after `Math.` takes 115 ms (Apple Silicon, 2026-12-24).
test('completion list in a Gleam tab', async () => {
  const { window } = await launchIn(seedGleam(gleamDrafts(1, 'import gleam/list\n')));
  await window.getByTestId('code-editor').locator('.view-lines').click();
  await window.keyboard.press(DOCUMENT_END_KEY);
  const measured: Record<'first' | 'module' | 'letter', number[]> = { first: [], module: [], letter: [] };
  for (let sample = 0; sample <= COMPLETION_SAMPLES; sample += 1) {
    await window.keyboard.type('list');
    await window.keyboard.press('Escape');
    measured[sample === 0 ? 'first' : 'module'].push(await measureKeyToList(window, '.'));
    await window.keyboard.press('Escape');
    await window.keyboard.press('Enter');
    measured.letter.push(await measureKeyToList(window, 'l'));
    await window.keyboard.press('Escape');
    await window.keyboard.press('Enter');
  }
  perf.record({ name: 'first completion list, Gleam tab', unit: 'ms', samples: measured.first, budget: 1000, note: 'starts the language server' });
  perf.record({ name: 'dot to completion list, Gleam tab', unit: 'ms', samples: measured.module, budget: 200 });
  perf.record({ name: 'letter to completion list, Gleam tab', unit: 'ms', samples: measured.letter, budget: 350, note: 'every name of every module' });
});

test('Stop of endless recursion in a Gleam tab', async () => {
  const { window } = await launchIn(seedGleam(gleamDrafts(1, 'fn forever(n) { forever(n + 1) }\nforever(0)')));
  const runButton = window.getByTestId('run-button');
  const samples: number[] = [];
  for (let sample = 0; sample < EDIT_SAMPLES; sample += 1) {
    if (sample > 0) await runButton.click();
    await expect(runButton).toHaveAttribute('data-status', 'running', { timeout: FIRST_VALUE_TIMEOUT_MS });
    await window.waitForTimeout(200);
    const stopAt = await window.evaluate(() => performance.now());
    await runButton.click();
    await expect(runButton).toHaveAttribute('data-status', 'stopped');
    samples.push((await window.evaluate(() => performance.now())) - stopAt);
  }
  perf.record({ name: 'Stop of endless recursion, Gleam tab', unit: 'ms', samples, budget: 100, note: 'Stop click → stopped' });
  expect(launched?.errors).toEqual([]);
});

// The compiler holds compiler-wasm; its memory grows over the first runs and
// is meant to level off (in plain Node, ~300 MiB after 500 compiles).
test('Gleam compiler memory over many edits', async () => {
  const current = await launchIn(seedGleam(gleamDrafts(1, 'let n = 1\nn + 1')));
  const { window } = current;
  await expect(outputLine(window, 2)).toHaveText('2', { timeout: FIRST_VALUE_TIMEOUT_MS });
  const afterFirstRun = await compilerMemoryMiB(current);
  await window.getByTestId('code-editor').locator('.view-lines').click();
  await window.keyboard.press(DOCUMENT_END_KEY);
  for (let edit = 0; edit < MEMORY_EDITS; edit += 1) {
    // `n + 1` ↔ `n + 10`: each edit a new run with a known value.
    const longer = edit % 2 === 0;
    if (longer) await window.keyboard.type('0');
    else await window.keyboard.press('Backspace');
    await expect(outputLine(window, 2)).toHaveText(longer ? '11' : '2');
  }
  perf.record({ name: 'private memory of the Gleam compiler, after the first run', unit: 'MiB', samples: afterFirstRun });
  perf.record({ name: `private memory of the Gleam compiler, after ${MEMORY_EDITS} edits`, unit: 'MiB', samples: await compilerMemoryMiB(current) });
});
