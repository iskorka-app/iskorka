import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';

import { createPerfRecorder } from '@iskorka/perf-kit';

import { launchApp } from '../e2e/app.ts';
import type { LaunchedApp } from '../e2e/app.ts';
import { elixirInstalled } from '../e2e/elixir.ts';
import { beamVms, cpuSeconds, installOutputProbe, measureActionToRender, measureEditToRender, privateMemoryMiB, seedProfile, waitForBeamVms } from './probes.ts';
import type { SeedDraft } from './probes.ts';
import { APP_PERF_RUN, RUN_ID_ENV } from './run.ts';

// Elixir tabs: a VM per tab, the runner built with the user's Elixir once.
// The numbers decide what hidden tabs keep. Skipped where Elixir is not
// installed.
const perf = { record: createPerfRecorder(APP_PERF_RUN, process.env[RUN_ID_ENV] ?? 'unnamed-run') };
// Monaco moves the cursor to the end of the document with Cmd+Down on macOS and Ctrl+End elsewhere.
const DOCUMENT_END_KEY = process.platform === 'darwin' ? 'Meta+ArrowDown' : 'Control+End';

const EDIT_SAMPLES = 5;
const STARTUP_REPETITIONS = 3;
const SETTLE_MS = 1500;
const IDLE_SAMPLE_MS = 1000;
const BUILD_TIMEOUT_MS = 120_000;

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

const elixirDrafts = (count: number, code: string): SeedDraft[] => Array.from({ length: count }, (_, index) => ({ id: `elixir-${index}`, code, environment: 'beam' }));

function seedElixir(drafts: SeedDraft[]): string {
  const profile = seedProfile(drafts);
  folders.push(profile);
  return profile;
}

async function launchIn(profile: string, extraEnv?: Record<string, string>): Promise<LaunchedApp> {
  launched = await launchApp({ userDataDirectory: profile, ...(extraEnv ? { extraEnv } : {}) });
  return launched;
}

const launchWith = (drafts: SeedDraft[], extraEnv?: Record<string, string>): Promise<LaunchedApp> => launchIn(seedElixir(drafts), extraEnv);

/** The snippet of the runner's own perf test (engines/beam/test/beam_runner/perf_test.exs): half the lines bind, half are auto-logged. */
const snippet = (lineCount: number): string =>
  Array.from({ length: lineCount / 2 }, (_, index) => `v${index + 1} = Enum.map(1..10, fn x -> x * ${index + 1} end) |> Enum.sum()\nv${index + 1} + 1`).join('\n');

/** Private memory of each Elixir tab's host process and of its VM. */
async function memoryPerElixirTab(current: LaunchedApp): Promise<{ hosts: number[]; vms: number[] }> {
  const hosts = await current.app.evaluate(({ app: electronApp }) =>
    electronApp
      .getAppMetrics()
      .filter((metric) => metric.name === 'iskorka-engine-beam')
      .map((metric) => ({ pid: metric.pid, kib: metric.memory.workingSetSize })),
  );
  const vms = await beamVms(current.app);
  return {
    hosts: hosts.map((host) => privateMemoryMiB(host.pid, host.kib)),
    vms: vms.map((pids) => pids.reduce((sum, pid) => sum + privateMemoryMiB(pid), 0)),
  };
}

test('Elixir tab, first build of the runner', async () => {
  // An empty cache: this launch compiles the runner with the machine's Elixir.
  const cache = mkdtempSync(path.join(os.tmpdir(), 'iskorka-perf-beam-cache-'));
  folders.push(cache);
  const startedAt = performance.now();
  const { window } = await launchWith(elixirDrafts(1, '1 + 2'), { ISKORKA_BEAM_RUNNER_CACHE: cache });
  await expect(outputLine(window, 1)).toHaveText('3', { timeout: BUILD_TIMEOUT_MS });
  perf.record({ name: 'Elixir tab, start to first value with the runner build', unit: 'ms', samples: [performance.now() - startedAt], note: 'one sample: mix compile of the runner, once per Elixir version' });
});

test('Elixir tab, start to first value with the runner built', async () => {
  // A launch that builds the shared cache if the runner's sources changed.
  const warmUp = await launchWith(elixirDrafts(1, '1 + 2'));
  await expect(outputLine(warmUp.window, 1)).toHaveText('3', { timeout: BUILD_TIMEOUT_MS });
  await closeApp();

  const measureStart = async (profile: string): Promise<number> => {
    const startedAt = performance.now();
    const { window } = await launchIn(profile);
    await expect(outputLine(window, 1)).toHaveText('3', { timeout: 30_000 });
    const elapsed = performance.now() - startedAt;
    await closeApp();
    return elapsed;
  };
  // A new profile looks for Elixir (the login shell's PATH and the usual
  // places); a restart takes the toolchain it remembered.
  const profile = seedElixir(elixirDrafts(1, '1 + 2'));
  const firstStart = await measureStart(profile);
  const restarts: number[] = [];
  for (let repetition = 0; repetition < STARTUP_REPETITIONS; repetition += 1) restarts.push(await measureStart(profile));
  perf.record({ name: 'Elixir tab, first start of a profile to first value', unit: 'ms', samples: [firstStart], note: 'looks for Elixir once' });
  perf.record({ name: 'Elixir tab, start to first value', unit: 'ms', samples: restarts, budget: 3000 });
});

for (const lineCount of [20, 300]) {
  test(`edit to value on a ${lineCount}-line Elixir tab`, async () => {
    const { window } = await launchWith(elixirDrafts(1, snippet(lineCount)));
    const last = lineCount / 2;
    const sum = 55 * last;
    await expect(outputLine(window, lineCount)).toHaveText(String(sum + 1), { timeout: BUILD_TIMEOUT_MS });
    await installOutputProbe(window);
    await window.getByTestId('code-editor').locator('.view-lines').click();
    await window.keyboard.press(DOCUMENT_END_KEY);
    const samples: number[] = [];
    let added = 1;
    for (let sample = 0; sample < EDIT_SAMPLES; sample += 1) {
      // `v150 + 1` becomes `v150 + 10`, `+ 100`, …
      added *= 10;
      samples.push(await measureEditToRender(window, lineCount, String(sum + added), 'exact', () => window.keyboard.type('0')));
    }
    perf.record({ name: `edit to value, ${lineCount}-line Elixir tab`, unit: 'ms', samples, budget: 100 });
  });
}

test('Stop of endless recursion in an Elixir tab', async () => {
  const code = 'defmodule Forever do\n  def go(n), do: go(n + 1)\nend\nForever.go(0)';
  const { window } = await launchWith(elixirDrafts(1, code));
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
  perf.record({ name: 'Stop of endless recursion, Elixir tab', unit: 'ms', samples, budget: 100, note: 'Stop click → stopped' });
  expect(launched?.errors).toEqual([]);
});

for (const tabCount of [1, 10]) {
  test(`${tabCount} restored Elixir tabs: restart to first value`, async () => {
    // The first launch looks for Elixir and remembers it; the measured ones are restarts.
    const profile = seedElixir(elixirDrafts(tabCount, '1 + 2'));
    const first = await launchIn(profile);
    await expect(outputLine(first.window, 1)).toHaveText('3', { timeout: BUILD_TIMEOUT_MS });
    let current = first;
    const firstValues: number[] = [];
    for (let repetition = 0; repetition < STARTUP_REPETITIONS; repetition += 1) {
      await closeApp();
      const startedAt = performance.now();
      current = await launchIn(profile);
      await expect(outputLine(current.window, 1)).toHaveText('3', { timeout: 30_000 });
      firstValues.push(performance.now() - startedAt);
    }
    // Only the shown tab has a VM: the others start theirs when first shown.
    await waitForBeamVms(current.app, 1);
    perf.record({ name: `restart to first value, ${tabCount} Elixir tabs`, unit: 'ms', samples: firstValues });
    if (tabCount > 1) return;

    // Memory and CPU of one Elixir tab, once it has settled.
    await current.window.waitForTimeout(SETTLE_MS);
    const memory = await memoryPerElixirTab(current);
    const vmPids = (await beamVms(current.app)).flat();
    const appCpu = () => current.app.evaluate(({ app: electronApp }) => electronApp.getAppMetrics().reduce((sum, metric) => sum + metric.cpu.percentCPUUsage, 0));
    await appCpu();
    const idle: number[] = [];
    for (let sample = 0; sample < 3; sample += 1) {
      const vmBefore = cpuSeconds(vmPids);
      await current.window.waitForTimeout(IDLE_SAMPLE_MS);
      const vmPercent = ((cpuSeconds(vmPids) - vmBefore) * 1000 * 100) / IDLE_SAMPLE_MS;
      idle.push((await appCpu()) + vmPercent);
    }
    perf.record({ name: 'private memory per Elixir tab host, 1 open', unit: 'MiB', samples: memory.hosts });
    perf.record({ name: 'private memory per BEAM VM, 1 open', unit: 'MiB', samples: memory.vms });
    perf.record({ name: 'idle CPU, 1 Elixir tabs', unit: '%', samples: idle, note: 'app processes and VM, per second of idle' });
  });
}

// What starting a VM on first show costs: click on a restored tab never
// shown before → its value. Each tab has its own code, so the value cannot
// be the previous tab's.
test('first show of a restored Elixir tab', async () => {
  const hidden = EDIT_SAMPLES;
  const drafts: SeedDraft[] = Array.from({ length: hidden + 1 }, (_, index) => ({ id: `elixir-${index}`, code: `1 + ${index + 2}`, environment: 'beam' }));
  const profile = seedElixir(drafts);
  const first = await launchIn(profile);
  await expect(outputLine(first.window, 1)).toHaveText('3', { timeout: BUILD_TIMEOUT_MS });
  await closeApp();
  const { window } = await launchIn(profile);
  await expect(outputLine(window, 1)).toHaveText('3', { timeout: 30_000 });
  await installOutputProbe(window);
  const samples: number[] = [];
  for (let index = 1; index <= hidden; index += 1) {
    samples.push(await measureActionToRender(window, 1, String(index + 3), () => window.getByTestId('draft-tab').nth(index).click()));
  }
  perf.record({ name: 'first show of a restored Elixir tab to its value', unit: 'ms', samples, note: 'host and VM start, first run' });
});
