import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { rmSync } from 'node:fs';
import { performance } from 'node:perf_hooks';

import { createPerfRecorder } from '@iskorka/perf-kit';

import { launchApp } from '../e2e/app.ts';
import type { LaunchedApp } from '../e2e/app.ts';
import { elixirInstalled } from '../e2e/elixir.ts';
import { installOutputProbe, measureEditToRender, seedProfile } from './probes.ts';
import type { SeedDraft } from './probes.ts';
import { APP_PERF_RUN, RUN_ID_ENV } from './run.ts';

// Gleam tabs on the BEAM: each run is compiled by the app's compiler to
// Erlang, then compiled again by the VM (`compile:file`) and run in the
// Elixir tabs' runner. The runner's first build, Gleam's libraries
// included, is the Elixir suite's. Skipped where Elixir is not installed.
const perf = { record: createPerfRecorder(APP_PERF_RUN, process.env[RUN_ID_ENV] ?? 'unnamed-run') };
// Monaco moves the cursor to the end of the document with Cmd+Down on macOS and Ctrl+End elsewhere.
const DOCUMENT_END_KEY = process.platform === 'darwin' ? 'Meta+ArrowDown' : 'Control+End';

const EDIT_SAMPLES = 5;
const STARTUP_REPETITIONS = 3;
const BUILD_TIMEOUT_MS = 120_000;
const FIRST_VALUE_TIMEOUT_MS = 30_000;

let launched: LaunchedApp | undefined;
let folders: string[] = [];

test.beforeEach(() => {
  test.skip(!elixirInstalled(), 'Elixir is not installed here');
});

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

const gleamBeamDrafts = (count: number, code: string): SeedDraft[] => Array.from({ length: count }, (_, index) => ({ id: `gleam-beam-${index}`, code, environment: 'gleam-beam' }));

function seedGleamBeam(drafts: SeedDraft[]): string {
  const profile = seedProfile(drafts);
  folders.push(profile);
  return profile;
}

async function launchIn(profile: string): Promise<LaunchedApp> {
  launched = await launchApp({ userDataDirectory: profile });
  return launched;
}

/** As the other suites' snippets: half the lines bind, half show a value. */
const snippet = (lineCount: number): string =>
  Array.from({ length: lineCount / 2 }, (_, index) => `let v${index + 1} = ${index + 1} * 55\nv${index + 1} + 1`).join('\n');

test('Gleam BEAM tab, start to first value', async () => {
  // A launch that builds the shared cache if the runner's sources changed.
  const profile = seedGleamBeam(gleamBeamDrafts(1, '1 + 2'));
  const warmUp = await launchIn(profile);
  await expect(outputLine(warmUp.window, 1)).toHaveText('3', { timeout: BUILD_TIMEOUT_MS });
  await closeApp();

  // A restart: the compiler process and the tab's VM start, then the first run compiles twice.
  const firstValues: number[] = [];
  for (let repetition = 0; repetition < STARTUP_REPETITIONS; repetition += 1) {
    const startedAt = performance.now();
    const { window } = await launchIn(profile);
    await expect(outputLine(window, 1)).toHaveText('3', { timeout: FIRST_VALUE_TIMEOUT_MS });
    firstValues.push(performance.now() - startedAt);
    await closeApp();
  }
  perf.record({ name: 'Gleam BEAM tab, start to first value', unit: 'ms', samples: firstValues, budget: 3000 });
});

for (const lineCount of [20, 300]) {
  test(`edit to value on a ${lineCount}-line Gleam BEAM tab`, async () => {
    const { window } = await launchIn(seedGleamBeam(gleamBeamDrafts(1, snippet(lineCount))));
    const last = lineCount / 2;
    const value = 55 * last;
    await expect(outputLine(window, lineCount)).toHaveText(String(value + 1), { timeout: BUILD_TIMEOUT_MS });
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
    perf.record({ name: `edit to value, ${lineCount}-line Gleam BEAM tab`, unit: 'ms', samples, budget: 100 });
  });
}

test('Stop of endless recursion in a Gleam BEAM tab', async () => {
  const { window } = await launchIn(seedGleamBeam(gleamBeamDrafts(1, 'fn forever(n: Int) -> Int { forever(n + 1) }\nforever(0)')));
  const runButton = window.getByTestId('run-button');
  const samples: number[] = [];
  for (let sample = 0; sample < EDIT_SAMPLES; sample += 1) {
    if (sample > 0) await runButton.click();
    await expect(runButton).toHaveAttribute('data-status', 'running', { timeout: BUILD_TIMEOUT_MS });
    await window.waitForTimeout(200);
    const stopAt = await window.evaluate(() => performance.now());
    await runButton.click();
    await expect(runButton).toHaveAttribute('data-status', 'stopped');
    samples.push((await window.evaluate(() => performance.now())) - stopAt);
  }
  perf.record({ name: 'Stop of endless recursion, Gleam BEAM tab', unit: 'ms', samples, budget: 100, note: 'Stop click → stopped' });
  expect(launched?.errors).toEqual([]);
});
