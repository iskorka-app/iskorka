import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';

import { createPerfRecorder } from '@iskorka/perf-kit';

import { clickMenuItem, launchApp } from '../e2e/app.ts';
import type { LaunchedApp } from '../e2e/app.ts';
import { installReact } from '../e2e/react-store.ts';
import { snippetText } from '../src/shared/snippets.ts';
import {
  installOutputProbe,
  lines,
  measureEditToRender,
  processMemory,
  seedProfile,
  seedTypedPackage,
  startFrameGaps,
  startTypingProbe,
  stopFrameGaps,
  typingSamples,
  waitForEngineHosts,
} from './probes.ts';
import type { SeedDraft } from './probes.ts';
import { APP_PERF_RUN, RUN_ID_ENV } from './run.ts';

// App-level perf scenarios. Each records metrics into the run named by
// globalSetup; globalTeardown compares medians with perf-baseline.json.
const perf = { record: createPerfRecorder(APP_PERF_RUN, process.env[RUN_ID_ENV] ?? 'unnamed-run') };
// Monaco moves the cursor to the end of the document with Cmd+Down on macOS and Ctrl+End elsewhere.
const DOCUMENT_END_KEY = process.platform === 'darwin' ? 'Meta+ArrowDown' : 'Control+End';

const EDIT_SAMPLES = 5;
const STARTUP_REPETITIONS = 3;
const SETTLE_MS = 1500;
const SCROLL_STEPS = 30;
const SCROLL_DELTA_PX = 240;

let launched: LaunchedApp | undefined;
let profile: string | undefined;

async function closeLaunched(): Promise<void> {
  await launched?.close();
  launched = undefined;
  if (profile) rmSync(profile, { recursive: true, force: true });
  profile = undefined;
}

test.afterEach(closeLaunched);

const outputLine = (page: Page, line: number) => page.locator(`[data-testid="output-line"][data-line="${line}"]`);

interface LaunchExtras {
  extraSwitches?: string[];
  settings?: Record<string, unknown>;
}

async function launchWith(drafts: SeedDraft[], activeId?: string, { extraSwitches = [], settings }: LaunchExtras = {}): Promise<LaunchedApp> {
  profile = seedProfile(drafts, activeId, settings);
  launched = await launchApp({ userDataDirectory: profile, extraSwitches });
  return launched;
}

type GcGlobal = typeof globalThis & { gc?: () => void };

/** Collects garbage in the renderer and main process before a memory sample (needs --expose-gc). */
async function collectGarbage(launchedApp: LaunchedApp): Promise<void> {
  await launchedApp.window.evaluate(() => (globalThis as GcGlobal).gc?.());
  await launchedApp.app.evaluate(() => (globalThis as GcGlobal).gc?.());
}

// 10 console.log call sites × 3 per tick × every 16 ms: 30 entries per tick, so
// the 10k-entries-per-run cap is reached after ~5 s of real streaming (the
// per-probe cap of 1000 would end a single-call-site flood almost at once).
const STREAMING_CODE = [
  'let tick = 0',
  'const timer = setInterval(() => {',
  '  for (let k = 0; k < 3; k++) {',
  ...Array.from({ length: 10 }, (_, site) => `    console.log('site ${site}', tick, k)`),
  '  }',
  '  if (++tick >= 400) clearInterval(timer)',
  '}, 16)',
].join('\n');

test('typing latency while another draft streams output', async () => {
  const { window } = await launchWith([{ id: 'stream', code: STREAMING_CODE }, { id: 'typing', code: '' }], 'typing');
  await window.getByTestId('code-editor').locator('.view-lines').click();
  await startTypingProbe(window);
  for (const character of '// typing while the other draft streams') await window.keyboard.type(character, { delay: 40 });
  perf.record({ name: 'typing latency, other draft streaming', unit: 'ms', samples: await typingSamples(window), note: 'keydown → editor text → next frame' });
});

test('frame gaps while the active draft streams 10k entries', async () => {
  const { window } = await launchWith([{ id: 'stream', code: STREAMING_CODE }]);
  await startFrameGaps(window);
  await expect(window.getByTestId('run-button')).toHaveAttribute('data-status', 'completed', { timeout: 30_000 });
  perf.record({ name: 'frame gap, active draft streaming 10k entries', unit: 'ms', samples: await stopFrameGaps(window) });
});

for (const lineCount of [300, 2000]) {
  test(`edit to render on a ${lineCount}-line draft`, async () => {
    const { window } = await launchWith([{ id: 'big', code: lines(lineCount, (line) => `${line} * 2`) }]);
    await expect(outputLine(window, lineCount)).toHaveText(String(lineCount * 2), { timeout: 30_000 });
    await installOutputProbe(window);
    await window.getByTestId('code-editor').locator('.view-lines').click();
    await window.keyboard.press(DOCUMENT_END_KEY);
    const samples: number[] = [];
    let factor = 2;
    for (let sample = 0; sample < EDIT_SAMPLES; sample += 1) {
      factor *= 10;
      samples.push(await measureEditToRender(window, lineCount, String(lineCount * factor), 'exact', () => window.keyboard.type('0')));
    }
    perf.record({ name: `edit to render, ${lineCount}-line draft`, unit: 'ms', samples, ...(lineCount === 300 ? { budget: 100 } : {}) });
  });
}

for (const draftCount of [1, 10]) {
  test(`cold start with ${draftCount} restored drafts`, async () => {
    const firstResult: number[] = [];
    const allHosts: number[] = [];
    for (let repetition = 0; repetition < STARTUP_REPETITIONS; repetition += 1) {
      const drafts = Array.from({ length: draftCount }, (_, index) => ({ id: `draft-${index}`, code: '1 + 2' }));
      const startedAt = performance.now();
      const { app, window } = await launchWith(drafts);
      await expect(outputLine(window, 1)).toHaveText('3', { timeout: 30_000 });
      firstResult.push(performance.now() - startedAt);
      await waitForEngineHosts(app, draftCount);
      allHosts.push(performance.now() - startedAt);
      await launched?.close();
      launched = undefined;
      if (profile) rmSync(profile, { recursive: true, force: true });
      profile = undefined;
    }
    perf.record({ name: `start to first result, ${draftCount} drafts`, unit: 'ms', samples: firstResult, ...(draftCount === 1 ? { budget: 3000 } : {}) });
    perf.record({ name: `start to all engine hosts, ${draftCount} drafts`, unit: 'ms', samples: allHosts });
  });
}

for (const draftCount of [1, 5, 10]) {
  test(`memory with ${draftCount} open drafts`, async () => {
    const drafts = Array.from({ length: draftCount }, (_, index) => ({ id: `draft-${index}`, code: '1 + 2' }));
    const { app, window } = await launchWith(drafts);
    await expect(outputLine(window, 1)).toHaveText('3');
    await waitForEngineHosts(app, draftCount);
    await window.waitForTimeout(SETTLE_MS);
    const memory = await processMemory(app);
    perf.record({ name: `engine host private memory per draft, ${draftCount} open`, unit: 'MiB', samples: memory.engineHostsMiB });
    perf.record({ name: `renderer private memory, ${draftCount} open`, unit: 'MiB', samples: [memory.rendererMiB] });
    perf.record({ name: `main process private memory, ${draftCount} open`, unit: 'MiB', samples: [memory.mainMiB] });
  });
}

test('memory growth over 100 runs', async () => {
  const current = await launchWith([{ id: 'loop', code: 'performance.now()' }], undefined, { extraSwitches: ['--js-flags=--expose-gc'] });
  const { app, window } = current;
  await expect(outputLine(window, 1)).not.toBeEmpty();
  const runOnce = async (): Promise<void> => {
    const before = await outputLine(window, 1).textContent();
    await clickMenuItem(app, 'run');
    await expect(outputLine(window, 1)).not.toHaveText(before ?? '');
  };
  // The allocator grows over the first runs and never returns RSS; compare steady state.
  for (let run = 0; run < 20; run += 1) await runOnce();
  await collectGarbage(current);
  await window.waitForTimeout(SETTLE_MS);
  const before = await processMemory(app);
  for (let run = 0; run < 100; run += 1) await runOnce();
  await collectGarbage(current);
  await window.waitForTimeout(SETTLE_MS);
  const after = await processMemory(app);
  perf.record({ name: 'engine host private growth over 100 runs', unit: 'MiB', samples: [(after.engineHostsMiB[0] ?? 0) - (before.engineHostsMiB[0] ?? 0)] });
  perf.record({ name: 'renderer private growth over 100 runs', unit: 'MiB', samples: [after.rendererMiB - before.rendererMiB] });
});

async function scrollGaps(page: Page): Promise<number[]> {
  await page.getByTestId('code-editor').hover();
  await startFrameGaps(page);
  for (let step = 0; step < SCROLL_STEPS; step += 1) {
    await page.mouse.wheel(0, step < SCROLL_STEPS / 2 ? SCROLL_DELTA_PX : -SCROLL_DELTA_PX);
    await page.waitForTimeout(16);
  }
  return stopFrameGaps(page);
}

test('frame gaps scrolling 500 lines with entries', async () => {
  const { window } = await launchWith([{ id: 'scroll', code: lines(500, (line) => `${line} * 2`) }]);
  await expect(outputLine(window, 500)).toHaveText('1000', { timeout: 30_000 });
  perf.record({ name: 'frame gap scrolling 500 lines with entries', unit: 'ms', samples: await scrollGaps(window) });
});

test('frame gaps scrolling 500 lines with inline values', async () => {
  const { window } = await launchWith([{ id: 'scroll', code: lines(500, (line) => `${line} * 2`) }], undefined, { settings: { outputMode: 'inline' } });
  await expect(window.getByTestId('code-editor').locator('.inline-value').first()).toBeVisible({ timeout: 30_000 });
  perf.record({ name: 'frame gap scrolling 500 lines with inline values', unit: 'ms', samples: await scrollGaps(window) });
});

test('frame gaps scrolling past a line with 1000 entries', async () => {
  const code = `for (let i = 0; i < 1000; i++) i //?\n${lines(200, (line) => `${line}`)}`;
  const { window } = await launchWith([{ id: 'wide', code }]);
  await expect(outputLine(window, 201)).toHaveText('200', { timeout: 30_000 });
  perf.record({ name: 'frame gap scrolling past a 1000-entry line', unit: 'ms', samples: await scrollGaps(window) });
});

test('preview of an object with 10k keys', async () => {
  const { window } = await launchWith([{ id: 'object', code: '' }]);
  await window.getByTestId('code-editor').locator('.view-lines').click();
  await installOutputProbe(window);
  const samples: number[] = [];
  for (let sample = 0; sample < EDIT_SAMPLES; sample += 1) {
    const size = 10_000 + sample;
    // The preview shows 100 keys and "…N more"; N tells this run's output from the previous one.
    samples.push(
      await measureEditToRender(window, 1, `…${size - 100} more }`, 'suffix', async () => {
        await window.keyboard.press('ControlOrMeta+A');
        await window.keyboard.type(`Object.fromEntries(Array.from({ length: ${size} }, (_, i) => ['k' + i, i]))`);
      }),
    );
  }
  perf.record({ name: 'edit to render, object of 10k keys', unit: 'ms', samples });
});

// Typings of an installed package go to the TypeScript worker, which runs
// in the renderer process. The import is typed after the app has settled;
// the typings are in once a type error they cause shows up.
// The Browser environment: each run in a fresh document of the draft's page.
// The target: for(;;){} in a Browser draft, Stop within 100 ms, the app
// alive.
test('Stop of an endless loop in a Browser draft', async () => {
  const { window } = await launchWith([{ id: 'loop', code: 'for (;;) {}', environment: 'browser' }], 'loop', { settings: { loopGuardMode: 'off' } });
  const runButton = window.getByTestId('run-button');
  const samples: number[] = [];
  for (let sample = 0; sample < EDIT_SAMPLES; sample += 1) {
    if (sample > 0) await runButton.click();
    await expect(runButton).toHaveAttribute('data-status', 'running');
    // The page is stuck in the loop by now.
    await window.waitForTimeout(200);
    const stopAt = await window.evaluate(() => performance.now());
    await runButton.click();
    await expect(runButton).toHaveAttribute('data-status', 'stopped');
    samples.push((await window.evaluate(() => performance.now())) - stopAt);
  }
  perf.record({ name: 'Stop of an endless loop, Browser draft', unit: 'ms', samples, budget: 100, note: 'Stop click → stopped, the page reset' });
  expect(launched?.errors).toEqual([]);
});

// File tabs are watched for changes made outside the app: the folders of
// their files, not a poll. A hundred open files must cost nothing while
// nothing changes.
test('idle CPU with 100 open file tabs', async () => {
  const folder = mkdtempSync(path.join(os.tmpdir(), 'iskorka-perf-files-'));
  const files = Array.from({ length: 100 }, (_, index) => {
    const file = path.join(folder, `script-${index}.ts`);
    writeFileSync(file, `${index} + 1`);
    return { id: `file-${index}`, code: '', file };
  });
  try {
    const { app, window } = await launchWith(files, 'file-0');
    await expect(outputLine(window, 1)).toHaveText('1', { timeout: 30_000 });
    await window.waitForTimeout(SETTLE_MS);
    const cpu = () => app.evaluate(({ app: electronApp }) => electronApp.getAppMetrics().reduce((sum, metric) => sum + metric.cpu.percentCPUUsage, 0));
    // The first reading starts the measuring interval.
    await cpu();
    const samples: number[] = [];
    for (let sample = 0; sample < 3; sample += 1) {
      await window.waitForTimeout(1000);
      samples.push(await cpu());
    }
    perf.record({ name: 'idle CPU, 100 open file tabs', unit: '%', samples, note: 'all processes of the app, per second of idle' });
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

// Packages of a Browser draft are bundled by esbuild in the engine host: the
// first run with React builds the bundles, later runs take them from the
// cache. The first bundle is measured once per launch, each with a new
// profile: a single sample found the OS file cache cold or warm and read
// 90-143 ms for the same build (2026-11-25), so the median of several is kept.
const FIRST_BUNDLE_LAUNCHES = 5;

test('React in a Browser draft, first bundle and from the cache', async () => {
  // 'function'.length is 8; each sample appends a 0 to the last line.
  const code = ["import { useState } from 'react'", "import { createRoot } from 'react-dom/client'", 'const same = typeof useState === typeof createRoot', 'String(typeof createRoot).length * 1'];
  const firstBundles: number[] = [];
  const fromCache: number[] = [];
  for (let launch = 1; launch <= FIRST_BUNDLE_LAUNCHES; launch += 1) {
    await closeLaunched();
    profile = seedProfile([{ id: 'react', code: '1', environment: 'browser' }]);
    installReact(profile);
    launched = await launchApp({ userDataDirectory: profile });
    const { window } = launched;
    await expect(outputLine(window, 1)).toHaveText('1', { timeout: 30_000 });
    await installOutputProbe(window);
    await window.getByTestId('code-editor').locator('.view-lines').click();
    await window.keyboard.press('ControlOrMeta+A');
    firstBundles.push(
      await measureEditToRender(window, 4, '8', 'exact', async () => {
        for (const [index, line] of code.entries()) {
          if (index > 0) await window.keyboard.press('Enter');
          await window.keyboard.type(line);
        }
      }),
    );
    // Runs from the cache are measured in the last launch only: they read no bundle from disk.
    if (launch === FIRST_BUNDLE_LAUNCHES) {
      let factor = 1;
      for (let sample = 0; sample < EDIT_SAMPLES; sample += 1) {
        factor *= 10;
        fromCache.push(await measureEditToRender(window, 4, String(8 * factor), 'exact', () => window.keyboard.type('0')));
      }
    }
    expect(launched.errors).toEqual([]);
  }
  perf.record({
    name: 'React in a Browser draft, first bundle',
    unit: 'ms',
    samples: firstBundles,
    note: `react + react-dom/client bundled by esbuild, one sample in each of ${FIRST_BUNDLE_LAUNCHES} launches, without the autorun pause`,
  });
  perf.record({ name: 'React in a Browser draft, from the cache', unit: 'ms', samples: fromCache, note: 'keystroke → value, without the autorun pause' });
});

for (const environment of ['node', 'browser']) {
  test(`edit to render, small ${environment} draft`, async () => {
    const { window } = await launchWith([{ id: 'small', code: '1 * 2', environment }]);
    await expect(outputLine(window, 1)).toHaveText('2', { timeout: 30_000 });
    await installOutputProbe(window);
    await window.getByTestId('code-editor').locator('.view-lines').click();
    await window.keyboard.press(DOCUMENT_END_KEY);
    const samples: number[] = [];
    let factor = 2;
    for (let sample = 0; sample < EDIT_SAMPLES; sample += 1) {
      factor *= 10;
      samples.push(await measureEditToRender(window, 1, String(factor), 'exact', () => window.keyboard.type('0')));
    }
    perf.record({ name: `edit to render, small ${environment} draft`, unit: 'ms', samples, budget: 100, note: 'keystroke → value, without the autorun pause' });
  });
}

// Showing a draft in another environment swaps the editor's globals (DOM or
// Node), and Monaco sends every extra lib to the TypeScript worker again.
// Measured: a fresh type error after the switch, against a switch within
// one environment, and the frames meanwhile.
test('switching drafts between environments', async () => {
  // A JSX mention loads React's typings, the heaviest bundled ones. Node knows no document.
  const code = "// React's typings load too: </b>\nconst title = (): string => document.title";
  const { window } = await launchWith(
    [
      { id: 'node', code },
      { id: 'browser', code, environment: 'browser' },
      { id: 'node-twin', code },
    ],
    'node',
  );
  const squiggles = window.getByTestId('code-editor').locator('.squiggly-error');
  await expect(squiggles).toHaveCount(1, { timeout: 30_000 });
  await window.waitForTimeout(SETTLE_MS);
  const errors: Record<string, number> = { node: 1, browser: 0, 'node-twin': 1 };
  const tabs = ['node', 'browser', 'node-twin'];
  let typedLines = 0;

  /** Shows a draft, adds a line with a type error and waits for its underline. */
  const switchAndBreak = async (id: string): Promise<number> => {
    await window.getByTestId('draft-title').nth(tabs.indexOf(id)).click();
    await window.getByTestId('code-editor').locator('.view-lines').click();
    await window.keyboard.press(DOCUMENT_END_KEY);
    await window.keyboard.press('Enter');
    await window.keyboard.type(`const wrong${++typedLines}: number = ''`);
    const typed = performance.now();
    errors[id] = (errors[id] ?? 0) + 1;
    await expect(squiggles).toHaveCount(errors[id] ?? 0, { timeout: 30_000 });
    return performance.now() - typed;
  };

  const otherEnvironment: number[] = [];
  const sameEnvironment: number[] = [];
  await startFrameGaps(window);
  for (let sample = 0; sample < EDIT_SAMPLES; sample++) {
    otherEnvironment.push(await switchAndBreak('browser'));
    otherEnvironment.push(await switchAndBreak('node'));
    sameEnvironment.push(await switchAndBreak('node-twin'));
    sameEnvironment.push(await switchAndBreak('node'));
  }
  const gaps = await stopFrameGaps(window);
  perf.record({ name: 'type check after a switch to another environment', unit: 'ms', samples: otherEnvironment, note: 'tab click, new line with a type error → its underline' });
  perf.record({ name: 'type check after a switch within an environment', unit: 'ms', samples: sameEnvironment, note: 'the same, between two Node drafts' });
  perf.record({ name: 'frame gap, switching drafts between environments', unit: 'ms', samples: gaps });
  expect(launched?.errors).toEqual([]);
});

test('typings of a package the size of @types/lodash', async () => {
  profile = seedProfile([{ id: 'typed', code: '' }]);
  seedTypedPackage(profile, 'big-typed');
  launched = await launchApp({ userDataDirectory: profile, extraSwitches: ['--js-flags=--expose-gc'] });
  const { window } = launched;
  await expect(window.getByTestId('code-editor').locator('.view-lines')).toBeVisible();
  await window.waitForTimeout(SETTLE_MS);
  await collectGarbage(launched);
  const before = await processMemory(launched.app);

  await window.getByTestId('code-editor').locator('.view-lines').click();
  await window.keyboard.type("import { fn0 } from 'big-typed'");
  await window.keyboard.press('Enter');
  await window.keyboard.type('const wrong: number = fn0');
  const typed = performance.now();
  await expect(window.getByTestId('code-editor').locator('.squiggly-error').first()).toBeVisible({ timeout: 60_000 });
  const ready = performance.now() - typed;

  await window.waitForTimeout(SETTLE_MS);
  await collectGarbage(launched);
  const after = await processMemory(launched.app);
  perf.record({ name: 'package typings ready, @types/lodash size', unit: 'ms', samples: [ready], note: 'last keystroke → type error from the typings' });
  perf.record({ name: 'renderer memory for package typings, @types/lodash size', unit: 'MiB', samples: [after.rendererMiB - before.rendererMiB] });
});

/** Unformatted TypeScript, four lines per block: what Prettier spreads over many lines. */
const unformattedBlocks = (blocks: number): string =>
  Array.from({ length: blocks }, (_, index) =>
    [
      `// block ${index}`,
      `interface Item${index} {id:number,name:string,tags:string[]}`,
      `function build${index}(items:Item${index}[],limit=10){return items.filter(item=>item.id>limit).map(item=>({...item,name:item.name.toUpperCase()}))}`,
      `const config${index}={alpha:${index},beta:[1,2,3],gamma:'value ${index}',delta:{nested:true,list:[${index},${index + 1}]}}`,
    ].join('\n'),
  ).join('\n');

type FormatProbeWindow = Window & { __formatKeyAt?: number; __formattedAt?: number };

/** Shift+Alt+F → the first frame with the formatted code in the editor. */
async function measureFormat(page: Page): Promise<number> {
  await page.evaluate(() => {
    const target = globalThis as unknown as FormatProbeWindow;
    target.__formattedAt = 0;
    const lines = document.querySelector('[data-testid="code-editor"] .view-lines');
    if (!lines) throw new Error('editor lines not found');
    window.addEventListener('keydown', () => (target.__formatKeyAt = performance.now()), { capture: true, once: true });
    const observer = new MutationObserver(() => {
      // Monaco draws spaces as no-break spaces.
      if (!lines.textContent?.replaceAll('\u00a0', ' ').includes('id: number;')) return;
      observer.disconnect();
      requestAnimationFrame((paintedAt) => (target.__formattedAt = paintedAt));
    });
    observer.observe(lines, { subtree: true, childList: true, characterData: true });
  });
  await page.keyboard.press('Shift+Alt+F');
  await expect.poll(() => page.evaluate(() => (globalThis as unknown as FormatProbeWindow).__formattedAt ?? 0), { timeout: 30_000 }).toBeGreaterThan(0);
  return page.evaluate(() => {
    const target = globalThis as unknown as FormatProbeWindow;
    return (target.__formattedAt ?? 0) - (target.__formatKeyAt ?? 0);
  });
}

// Prettier formats in a worker of its own: Shift+Alt+F to the formatted
// code on screen, the first time (Prettier starts) and again after Undo,
// and the frames meanwhile: the page must not stall on a large file.
test('Prettier on a 2000-line file', async () => {
  const { window } = await launchWith([{ id: 'messy', code: unformattedBlocks(500) }]);
  const editorLines = window.getByTestId('code-editor').locator('.view-lines');
  await expect(editorLines).toContainText('{id:number,name:string');
  await window.waitForTimeout(SETTLE_MS);
  await editorLines.click();
  await startFrameGaps(window);
  const formats: number[] = [];
  for (let sample = 0; sample <= EDIT_SAMPLES; sample += 1) {
    if (sample > 0) {
      await window.keyboard.press('ControlOrMeta+Z');
      await expect(editorLines).toContainText('{id:number,name:string');
    }
    formats.push(await measureFormat(window));
  }
  const gaps = await stopFrameGaps(window);
  const [first, ...again] = formats;
  perf.record({ name: 'Prettier, 2000-line file, first format', unit: 'ms', samples: [first ?? 0], note: 'Shift+Alt+F → formatted code painted; Prettier starts' });
  perf.record({ name: 'Prettier, 2000-line file, again', unit: 'ms', samples: again, note: 'the same after Undo' });
  perf.record({ name: 'frame gap, Prettier formatting 2000 lines', unit: 'ms', samples: gaps });
  expect(launched?.errors).toEqual([]);
});

// The worker stays for the next format; what it holds once it has formatted a small draft.
test('renderer memory for Prettier', async () => {
  const current = await launchWith([{ id: 'small', code: unformattedBlocks(1) }], undefined, { extraSwitches: ['--js-flags=--expose-gc'] });
  const { app, window } = current;
  const editorLines = window.getByTestId('code-editor').locator('.view-lines');
  await expect(editorLines).toContainText('{id:number,name:string');
  await window.waitForTimeout(SETTLE_MS);
  await collectGarbage(current);
  const before = await processMemory(app);
  await editorLines.click();
  await measureFormat(window);
  await window.waitForTimeout(SETTLE_MS);
  await collectGarbage(current);
  const after = await processMemory(app);
  perf.record({ name: 'renderer memory for Prettier', unit: 'MiB', samples: [after.rendererMiB - before.rendererMiB], note: 'the worker with the TypeScript parser, after one format' });
  expect(current.errors).toEqual([]);
});

/** A snippets folder of `count` ten-line snippets in the profile. */
function seedSnippets(profileDirectory: string, count: number): string {
  const folder = path.join(profileDirectory, 'snippets');
  mkdirSync(folder);
  for (let index = 0; index < count; index += 1) {
    const body = lines(10, (line) => `const value${index}_${line} = ${line} * ${index}`);
    writeFileSync(path.join(folder, `snippet-${index}.md`), snippetText({ name: `Snippet ${index}`, description: `Ten lines, number ${index}`, language: 'ts', body }));
  }
  return folder;
}

// Snippets join the completion list: with 500 of them, typing a word that
// matches them all must stay as quick as typing without them.
test('typing latency with 500 snippets in the completion list', async () => {
  profile = seedProfile([{ id: 'typing', code: '' }]);
  seedSnippets(profile, 500);
  launched = await launchApp({ userDataDirectory: profile });
  const { window } = launched;
  const editorLines = window.getByTestId('code-editor').locator('.view-lines');
  await editorLines.click();
  await window.waitForTimeout(SETTLE_MS);
  await startTypingProbe(window);
  for (let word = 0; word < 3; word += 1) {
    for (const character of 'snippet') await window.keyboard.type(character, { delay: 40 });
    await expect(window.locator('.suggest-widget .monaco-list-row').first()).toBeVisible();
    await window.keyboard.press('Escape');
    await window.keyboard.press('Enter');
  }
  perf.record({ name: 'typing latency, 500 snippets in the completion list', unit: 'ms', samples: await typingSamples(window), note: 'keydown → editor text → next frame' });
  expect(launched.errors).toEqual([]);
});

// The snippets folder is watched; a change outside the app re-reads the
// whole folder. With 500 snippets: a file written → its row in the panel.
test('snippet written outside the app to the panel, 500 snippets', async () => {
  profile = seedProfile([{ id: 'idle', code: '' }]);
  const folder = seedSnippets(profile, 500);
  launched = await launchApp({ userDataDirectory: profile });
  const { window } = launched;
  await window.getByTestId('activity-snippets').click();
  await expect(window.getByTestId('snippet-item')).toHaveCount(500, { timeout: 30_000 });
  await window.waitForTimeout(SETTLE_MS);
  const samples: number[] = [];
  for (let sample = 0; sample < EDIT_SAMPLES; sample += 1) {
    const id = `outside-${sample}.md`;
    const writtenAt = performance.now();
    writeFileSync(path.join(folder, id), snippetText({ name: `Outside ${sample}`, description: '', language: 'ts', body: '1' }));
    await window.locator(`[data-testid="snippet-item"][data-id="${id}"]`).waitFor({ timeout: 10_000 });
    samples.push(performance.now() - writtenAt);
  }
  perf.record({ name: 'snippet written outside the app to the panel, 500 snippets', unit: 'ms', samples, note: 'includes the 100 ms the watch waits for a burst to settle' });
  expect(launched.errors).toEqual([]);
});
