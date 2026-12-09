import { expect } from '@playwright/test';
import type { ElectronApplication, Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// Read-only measuring helpers for the app perf suite. Page-side probes run on
// the page's own clock (performance.now) and only observe the DOM.

/** Must match AUTO_RUN_DEBOUNCE_MS in the renderer. */
export const AUTO_RUN_DEBOUNCE_MS = 150;
const ENGINE_HOST_NAME = 'iskorka-engine-js';
const BEAM_HOST_NAME = 'iskorka-engine-beam';
const KIB_PER_MIB = 1024;

export interface SeedDraft {
  id: string;
  code: string;
  environment?: string;
  /** A file tab: its code is read from this file. */
  file?: string;
}

/** A throwaway profile with drafts already saved, the way a restart finds them. */
export function seedProfile(drafts: SeedDraft[], activeId = drafts[0]?.id, settings?: Record<string, unknown>): string {
  const profile = mkdtempSync(path.join(os.tmpdir(), 'iskorka-perf-'));
  writeFileSync(path.join(profile, 'drafts.json'), JSON.stringify({ open: drafts, activeId, closed: [] }));
  if (settings) writeFileSync(path.join(profile, 'settings.json'), JSON.stringify(settings));
  return profile;
}

/** Files of the synthetic typed package: about the size of @types/lodash (700 files, 850 KiB). */
const TYPED_PACKAGE_FILES = 700;

/**
 * Puts a package into the profile's package store whose typings weigh about
 * what @types/lodash does, as declarations with generics and overloads that
 * keep TypeScript's checker busy; its code is a stub. No registry involved.
 */
export function seedTypedPackage(profile: string, name: string): void {
  const directory = path.join(profile, 'package-store', 'node_modules', name);
  mkdirSync(path.join(directory, 'lib'), { recursive: true });
  writeFileSync(path.join(profile, 'package-store', 'package.json'), JSON.stringify({ dependencies: { [name]: '^1.0.0' } }));
  writeFileSync(path.join(directory, 'package.json'), JSON.stringify({ name, version: '1.0.0', main: 'index.js', types: 'index.d.ts' }));
  writeFileSync(path.join(directory, 'index.js'), 'module.exports = {};\n');
  writeFileSync(
    path.join(directory, 'lib', 'common.d.ts'),
    'export type List<T> = ArrayLike<T>;\nexport type Many<T> = T | ReadonlyArray<T>;\nexport type Iteratee<T, R> = (value: T, index: number, collection: List<T>) => R;\n',
  );
  const exports: string[] = [];
  for (let index = 0; index < TYPED_PACKAGE_FILES; index += 1) {
    exports.push(`export * from './lib/f${index}';`);
    writeFileSync(
      path.join(directory, 'lib', `f${index}.d.ts`),
      [
        "import type { Iteratee, List, Many } from './common';",
        `export interface Options${index}<T> {`,
        '  readonly items: ReadonlyArray<T>;',
        '  mapper?: (value: T, index: number) => Many<T>;',
        '  compare?: (left: T, right: T) => number;',
        '}',
        `/** Function ${index}: chunks, picks or maps, depending on its arguments. */`,
        `export declare function fn${index}<T>(array: List<T> | null | undefined, size?: number): T[][];`,
        `export declare function fn${index}<T, K extends keyof T>(object: T, key: K): T[K];`,
        `export declare function fn${index}<T, R>(collection: List<T>, iteratee: Iteratee<T, R>, options?: Options${index}<T>): R[];`,
        `export declare function fn${index}<T extends object>(object: T, ...keys: Array<Many<keyof T>>): Partial<T>;`,
        '',
      ].join('\n'),
    );
  }
  writeFileSync(path.join(directory, 'index.d.ts'), `${exports.join('\n')}\n`);
}

export const lines = (count: number, line: (index: number) => string): string =>
  Array.from({ length: count }, (_, index) => line(index + 1)).join('\n');

interface ProcessMemory {
  engineHostsMiB: number[];
  rendererMiB: number;
  mainMiB: number;
}

const UNIT_TO_MIB: Record<string, number> = { K: 1 / KIB_PER_MIB, M: 1, G: KIB_PER_MIB };

/**
 * Memory a process owns: macOS physical footprint (what Activity Monitor
 * shows), Linux PSS. RSS would count shared pages (Electron, oxc binaries) in
 * every process and made one engine host look three times its real cost.
 */
export function privateMemoryMiB(pid: number, rssKib = 0): number {
  if (process.platform === 'darwin') {
    const summary = execFileSync('vmmap', ['-summary', String(pid)], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    const match = /Physical footprint:\s+([\d.]+)([KMG])/.exec(summary);
    if (match) return Number(match[1]) * (UNIT_TO_MIB[match[2] as string] ?? 1);
  } else if (process.platform === 'linux') {
    const match = /^Pss:\s+(\d+) kB/m.exec(readFileSync(`/proc/${pid}/smaps_rollup`, 'utf8'));
    if (match) return Number(match[1]) / KIB_PER_MIB;
  }
  return rssKib / KIB_PER_MIB;
}

export async function processMemory(app: ElectronApplication): Promise<ProcessMemory> {
  const metrics = await app.evaluate(({ app: electronApp }) =>
    electronApp.getAppMetrics().map((metric) => ({ pid: metric.pid, type: metric.type, name: metric.name, kib: metric.memory.workingSetSize })),
  );
  const memoryOf = (metric: (typeof metrics)[number] | undefined): number => (metric ? privateMemoryMiB(metric.pid, metric.kib) : 0);
  return {
    engineHostsMiB: metrics.filter((metric) => metric.name === ENGINE_HOST_NAME).map(memoryOf),
    rendererMiB: memoryOf(metrics.find((metric) => metric.type === 'Tab')),
    mainMiB: memoryOf(metrics.find((metric) => metric.type === 'Browser')),
  };
}

/** Engine host count, without the cost of reading private memory. */
async function engineHostCount(app: ElectronApplication): Promise<number> {
  return app.evaluate(({ app: electronApp }, name) => electronApp.getAppMetrics().filter((metric) => metric.name === name).length, ENGINE_HOST_NAME);
}

/** Pids of the app's processes whose metric has this name. */
async function processesNamed(app: ElectronApplication, name: string): Promise<number[]> {
  return app.evaluate(({ app: electronApp }, wanted) => electronApp.getAppMetrics().filter((metric) => metric.name === wanted).map((metric) => metric.pid), name);
}

/** Every process under these, from `ps` (macOS and Linux). */
function descendantsOf(parents: readonly number[]): number[] {
  const table = execFileSync('ps', ['-Ao', 'pid=,ppid='], { encoding: 'utf8' })
    .trim()
    .split('\n')
    .map((row) => row.trim().split(/\s+/).map(Number) as [number, number]);
  const found: number[] = [];
  let frontier = [...parents];
  while (frontier.length > 0) {
    const children = table.filter(([, ppid]) => frontier.includes(ppid)).map(([pid]) => pid);
    found.push(...children);
    frontier = children;
  }
  return found;
}

/**
 * The BEAM VMs of Elixir tabs: children of the BEAM hosts (beam.smp and its
 * erl_child_setup), not in the app's metrics. One entry per host.
 */
export async function beamVms(app: ElectronApplication): Promise<number[][]> {
  return (await processesNamed(app, BEAM_HOST_NAME)).map((host) => descendantsOf([host]));
}

export async function waitForBeamVms(app: ElectronApplication, count: number, timeout = 60_000): Promise<void> {
  await expect.poll(async () => (await beamVms(app)).filter((vm) => vm.length > 0).length, { timeout }).toBe(count);
}

/** CPU seconds these processes have used, from `ps` (`[[dd-]hh:]mm:ss.ss`). */
export function cpuSeconds(pids: readonly number[]): number {
  if (pids.length === 0) return 0;
  const rows = execFileSync('ps', ['-o', 'time=', '-p', pids.join(',')], { encoding: 'utf8' }).trim().split('\n');
  return rows.reduce((sum, row) => {
    const [days, clock] = row.trim().includes('-') ? row.trim().split('-') : ['0', row.trim()];
    const seconds = (clock ?? '').split(':').reduce((total, part) => total * 60 + Number(part), 0);
    return sum + Number(days) * 86_400 + seconds;
  }, 0);
}

export async function waitForEngineHosts(app: ElectronApplication, count: number, timeout = 60_000): Promise<void> {
  await expect.poll(() => engineHostCount(app), { timeout }).toBe(count);
}

type ProbeWindow = Window & {
  __frameGaps?: number[];
  __frameProbeOn?: boolean;
  __typingSamples?: number[];
  __lastKeyAt?: number;
  __output?: { line: number; expected: string; mode: OutputMatch; renderedAt: number };
};


/** Starts recording the gap between consecutive animation frames. */
export async function startFrameGaps(page: Page): Promise<void> {
  await page.evaluate(() => {
    const target = globalThis as unknown as ProbeWindow;
    target.__frameGaps = [];
    target.__frameProbeOn = true;
    let last = performance.now();
    const tick = (now: number): void => {
      if (!target.__frameProbeOn) return;
      target.__frameGaps?.push(now - last);
      last = now;
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
}

export async function stopFrameGaps(page: Page): Promise<number[]> {
  return page.evaluate(() => {
    const target = globalThis as unknown as ProbeWindow;
    target.__frameProbeOn = false;
    return target.__frameGaps ?? [];
  });
}

/** Keydown → editor text changed → next frame, per keystroke. */
export async function startTypingProbe(page: Page): Promise<void> {
  await page.evaluate(() => {
    const target = globalThis as unknown as ProbeWindow;
    target.__typingSamples = [];
    let pending = false;
    window.addEventListener('keydown', () => {
      target.__lastKeyAt = performance.now();
      pending = true;
    }, { capture: true });
    const lines = document.querySelector('[data-testid="code-editor"] .view-lines');
    if (!lines) throw new Error('editor lines not found');
    new MutationObserver(() => {
      if (!pending) return;
      pending = false;
      const keyAt = target.__lastKeyAt ?? 0;
      requestAnimationFrame((paintedAt) => target.__typingSamples?.push(paintedAt - keyAt));
    }).observe(lines, { subtree: true, childList: true, characterData: true });
  });
}

export async function typingSamples(page: Page): Promise<number[]> {
  return page.evaluate(() => (globalThis as unknown as ProbeWindow).__typingSamples ?? []);
}

export type OutputMatch = 'exact' | 'suffix';

/** Watches one output line for an expected text (exact, or as its ending). */
export async function installOutputProbe(page: Page): Promise<void> {
  await page.evaluate(() => {
    const target = globalThis as unknown as ProbeWindow;
    window.addEventListener('keydown', () => (target.__lastKeyAt = performance.now()), { capture: true });
    new MutationObserver(() => {
      const watch = target.__output;
      if (!watch || watch.renderedAt !== 0) return;
      const text = document.querySelector(`[data-testid="output-line"][data-line="${watch.line}"]`)?.textContent ?? '';
      if (watch.mode === 'exact' ? text === watch.expected : text.endsWith(watch.expected)) watch.renderedAt = performance.now();
    }).observe(document.body, { subtree: true, childList: true, characterData: true });
  });
}

/** Runs `action` (a click), then returns the time from just before it to the expected text on `line`. */
export async function measureActionToRender(page: Page, line: number, expected: string, action: () => Promise<void>): Promise<number> {
  const startedAt = await page.evaluate(
    (watch) => {
      (globalThis as unknown as ProbeWindow).__output = { ...watch, mode: 'exact', renderedAt: 0 };
      return performance.now();
    },
    { line, expected },
  );
  await action();
  await expect.poll(() => page.evaluate(() => (globalThis as unknown as ProbeWindow).__output?.renderedAt ?? 0), { timeout: 30_000 }).toBeGreaterThan(0);
  return (await page.evaluate(() => (globalThis as unknown as ProbeWindow).__output?.renderedAt ?? 0)) - startedAt;
}

/**
 * Runs `edit`, then returns the time from its last keystroke to the expected
 * text on `line`, minus the autorun debounce: what the user waits once they
 * stop typing.
 */
export async function measureEditToRender(page: Page, line: number, expected: string, mode: OutputMatch, edit: () => Promise<void>): Promise<number> {
  await page.evaluate(
    (watch) => {
      (globalThis as unknown as ProbeWindow).__output = { ...watch, renderedAt: 0 };
    },
    { line, expected, mode },
  );
  await edit();
  await expect.poll(() => page.evaluate(() => (globalThis as unknown as ProbeWindow).__output?.renderedAt ?? 0), { timeout: 30_000 }).toBeGreaterThan(0);
  return page.evaluate((debounce) => {
    const target = globalThis as unknown as ProbeWindow;
    return (target.__output?.renderedAt ?? 0) - (target.__lastKeyAt ?? 0) - debounce;
  }, AUTO_RUN_DEBOUNCE_MS);
}

