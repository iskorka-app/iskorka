#!/usr/bin/env node
/**
 * Script: Engine micro-benchmarks (perf suite, engine part).
 *
 * Created: 2026-11-23
 * Last updated: 2026-11-23 (hot loop with and without the loop guard)
 * Status: active
 *
 * Purpose:
 *   Time the parts of a run that do not depend on the UI — instrumentation,
 *   value serialization, a run in a cold and in a warm worker, a hot loop with
 *   and without the loop guard — and compare the medians with
 *   perf/perf-baseline.json for this platform.
 *
 * Context:
 *   Runs natively under Electron's Node (strip-only TypeScript), not under
 *   vitest: vitest's module runner turns every call through an imported
 *   binding into a getter lookup and made serialization 4x slower than in the
 *   app.
 *
 * When to use:
 *   `pnpm perf` (repository root) or `pnpm --filter @iskorka/engine-js perf`.
 *
 * When not to use:
 *   Not part of `pnpm test` or the per-push CI job; numbers are only comparable
 *   on the same platform as the baseline.
 *
 * Inputs:
 *   - perf/perf-baseline.json
 *
 * Outputs:
 *   - <repo>/perf-results/engine/<run-id>.json
 *   - a table on stdout; exit code 1 on a regression or a broken budget
 *
 * Side effects:
 *   - creates and removes a temporary tab folder in the OS temp directory
 *   - with PERF_UPDATE_BASELINE=1, rewrites perf/perf-baseline.json
 *
 * Safety / idempotency:
 *   Safe to rerun; every run gets its own results file.
 *
 * Usage:
 *   ELECTRON_RUN_AS_NODE=1 electron perf/engine.perf.ts
 *   PERF_UPDATE_BASELINE=1 pnpm --filter @iskorka/engine-js perf
 *
 * Related:
 *   - packages/perf-kit/src/index.ts
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';

import type { LoopGuard } from '@iskorka/engine-protocol';
import { assertHealthy, createPerfRecorder, createRunId, finishPerfRun, sampleMs } from '@iskorka/perf-kit';

import { instrument } from '../src/instrument/instrument.ts';
import { startLoopWatchdog } from '../src/runtime/loop-watchdog.ts';
import { serializeValue } from '../src/runtime/serialize.ts';
import { createTabFixture } from '../test/helpers/tab-fixture.ts';

const repositoryRoot = path.resolve(fileURLToPath(new URL('../../..', import.meta.url)));
const runOptions = { suite: 'engine', baselinePath: fileURLToPath(new URL('./perf-baseline.json', import.meta.url)), repositoryRoot };
const runId = createRunId();
const startedAt = new Date().toISOString();
const record = createPerfRecorder(runOptions, runId);
const RUN_WORKER_URL = new URL('../src/runtime/run-worker.ts', import.meta.url);
const SAMPLES = 20;
const WARMUPS = 10;
const WORKER_REPETITIONS = 10;
/** Time for a spare worker to finish loading its modules before it is used. */
const WARM_UP_MS = 1000;

// Typical draft code: interfaces, magic comments, loops, a callee probe.
function draftSource(lines: number): string {
  const block = (n: number): string[] => [
    `interface User${n} { name: string; age: number }`,
    `const users${n}: User${n}[] = [{ name: 'a', age: 1 }, { name: 'b', age: 2 }]`,
    `users${n} //? $.map((u) => u.name)`,
    `const total${n} = users${n}.reduce((sum, u) => sum + u.age, 0) //?`,
    `for (const user of users${n}) /*?*/ {`,
    '  if (user.age > 1) /*?*/ {',
    '    console.log(user.name.toUpperCase() /*?*/)',
    '  }',
    '}',
    `const counter${n} = { step: 2, next(v: number) { return v + this.step } }`,
    `counter${n}.next /*?*/ (40)`,
    `total${n} * 2`,
  ];
  return Array.from({ length: Math.ceil(lines / 12) }, (_, n) => block(n).join('\n')).join('\n');
}

async function benchInstrument(): Promise<void> {
  for (const lines of [84, 360, 2100]) {
    const source = draftSource(lines);
    const samples = await sampleMs(() => instrument(source, { filename: '/tmp/__entry__.tsx', runtimeGlobal: '__iskorkaProbes', provideRequire: true, logpoints: [3, 7] }), SAMPLES, WARMUPS);
    record({ name: `instrument ${lines} lines`, unit: 'ms', samples });
  }
}

async function benchSerialize(): Promise<void> {
  const wideObject = Object.fromEntries(Array.from({ length: 10_000 }, (_, index) => [`k${index}`, index]));
  const longArray = Array.from({ length: 100_000 }, (_, index) => index);
  const nested = Object.fromEntries(
    Array.from({ length: 100 }, (_, outer) => [`o${outer}`, Object.fromEntries(Array.from({ length: 100 }, (_, inner) => [`i${inner}`, { v: inner }]))]),
  );
  // A run serializes in a fresh worker, so the first call is what users see.
  const coldStarted = performance.now();
  serializeValue(nested);
  record({ name: 'serialize 100x100 nested object, first call', unit: 'ms', samples: [performance.now() - coldStarted] });
  record({ name: 'serialize object of 10k keys', unit: 'ms', samples: await sampleMs(() => serializeValue(wideObject), SAMPLES, WARMUPS) });
  record({ name: 'serialize array of 100k numbers', unit: 'ms', samples: await sampleMs(() => serializeValue(longArray), SAMPLES, WARMUPS) });
  record({ name: 'serialize 100x100 nested object', unit: 'ms', samples: await sampleMs(() => serializeValue(nested), SAMPLES, WARMUPS) });
}

function runToExit(worker: Worker, workingDirectory: string, packageStoreDirectory: string, source = '1 + 1', loopGuard?: LoopGuard): Promise<void> {
  return new Promise((resolve, reject) => {
    const watchdog = loopGuard?.timeMs === undefined ? undefined : startLoopWatchdog(loopGuard.timeMs);
    worker.once('exit', () => {
      watchdog?.stop();
      resolve();
    });
    worker.once('error', reject);
    // The run is over at `idle`; a worker that keeps values would stay alive.
    worker.on('message', (message: { type: string }) => {
      if (message.type === 'idle') void worker.terminate();
    });
    const request = { workingDirectory, packageStoreDirectory, source, ...(loopGuard ? { loopGuard } : {}) };
    worker.postMessage({ type: 'start', request, ...(watchdog ? { loopGuardBuffer: watchdog.buffer } : {}) });
  });
}

async function benchWorkers(): Promise<void> {
  const tab = createTabFixture('none');
  try {
    const cold: number[] = [];
    const warm: number[] = [];
    for (let index = 0; index < WORKER_REPETITIONS; index += 1) {
      const started = performance.now();
      await runToExit(new Worker(RUN_WORKER_URL), tab.workingDirectory, tab.packageStoreDirectory);
      cold.push(performance.now() - started);

      const spare = new Worker(RUN_WORKER_URL);
      await new Promise((resolve) => setTimeout(resolve, WARM_UP_MS));
      const warmStarted = performance.now();
      await runToExit(spare, tab.workingDirectory, tab.packageStoreDirectory);
      warm.push(performance.now() - warmStarted);
    }
    record({ name: 'run 1 + 1 in a cold worker', unit: 'ms', samples: cold, note: 'new Worker, module load, instrument, run, natural exit' });
    record({ name: 'run 1 + 1 in a warm spare worker', unit: 'ms', samples: warm, note: 'worker loaded 1 s before the run' });
  } finally {
    tab.cleanup();
  }
}

// Ten million iterations of a tight loop: the loop guard's check runs on each.
const HOT_LOOP = 'let total = 0\nfor (let i = 0; i < 1e7; i++) total += i\nexport const result = total';
const HOT_LOOP_REPETITIONS = 5;
/** 1.5 ns per iteration. An earlier design with a call in the loop cost 4 ns, 4x on this loop. */
const LOOP_GUARD_OVERHEAD_BUDGET_MS = 15;

async function benchLoopGuard(): Promise<void> {
  const tab = createTabFixture('none');
  try {
    const timeRun = async (loopGuard: LoopGuard | undefined): Promise<number> => {
      const worker = new Worker(RUN_WORKER_URL);
      await new Promise((resolve) => setTimeout(resolve, WARM_UP_MS));
      const started = performance.now();
      await runToExit(worker, tab.workingDirectory, tab.packageStoreDirectory, HOT_LOOP, loopGuard);
      return performance.now() - started;
    };
    const off: number[] = [];
    const on: number[] = [];
    for (let index = 0; index < HOT_LOOP_REPETITIONS; index += 1) {
      off.push(await timeRun(undefined));
      on.push(await timeRun({ timeMs: 60_000, iterations: 1_000_000_000 }));
    }
    record({ name: 'hot loop of 1e7 iterations, loop guard off', unit: 'ms', samples: off, note: 'warm worker, whole run' });
    record({ name: 'hot loop of 1e7 iterations, loop guard on', unit: 'ms', samples: on, note: 'both limits, far from reached' });
    record({
      name: 'loop guard overhead on a hot loop of 1e7 iterations',
      unit: 'ms',
      samples: on.map((sample, index) => sample - (off[index] ?? 0)),
      budget: LOOP_GUARD_OVERHEAD_BUDGET_MS,
    });
  } finally {
    tab.cleanup();
  }
}

await benchSerialize();
await benchInstrument();
await benchWorkers();
await benchLoopGuard();
try {
  assertHealthy(finishPerfRun(runOptions, runId, startedAt));
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
