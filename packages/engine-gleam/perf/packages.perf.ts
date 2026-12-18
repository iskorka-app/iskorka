#!/usr/bin/env node
/**
 * Script: Gleam compile time with Hex packages installed (perf suite, Gleam part).
 *
 * Created: 2026-12-18
 * Status: active
 *
 * Purpose:
 *   Time compiler-wasm compiling a tab that imports lustre, against the
 *   cache the native gleam wrote for lustre and its dependencies, on both
 *   targets; the median must stay within the budget (15 ms; ~7 ms when the
 *   approach was tried).
 *
 * Context:
 *   Each run of a Gleam tab compiles it. Installed packages join the
 *   compiler's project from their cache, so they must cost little more than
 *   the stdlib alone (~3 ms).
 *
 * When to use:
 *   `pnpm perf` (repository root) or `pnpm --filter @iskorka/engine-gleam perf`.
 *
 * When not to use:
 *   Not part of `pnpm test` or CI: it needs hex.pm, and numbers compare only
 *   on the platform of the baseline.
 *
 * Inputs:
 *   - hex.pm: lustre and its dependencies, through the native gleam
 *   - perf/perf-baseline.json
 *
 * Outputs:
 *   - <repo>/perf-results/gleam-packages/<run-id>.json
 *   - a table on stdout; exit code 1 on a regression or a broken budget
 *
 * Side effects:
 *   - builds a package store in a temporary folder and removes it
 *   - gleam caches the downloaded tarballs in its own cache folder
 *   - with PERF_UPDATE_BASELINE=1, rewrites perf/perf-baseline.json
 *
 * Safety / idempotency:
 *   Safe to rerun; every run gets its own results file.
 *
 * Environment:
 *   The host's native gleam (node scripts/fetch-gleam.mjs); erlc on PATH for
 *   the Erlang target, which is skipped without it.
 *
 * Usage:
 *   node perf/packages.perf.ts
 *   PERF_UPDATE_BASELINE=1 pnpm --filter @iskorka/engine-gleam perf
 *
 * Related:
 *   - packages/perf-kit/src/index.ts
 *   - packages/engine-js/perf/engine.perf.ts
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { assertHealthy, createPerfRecorder, createRunId, finishPerfRun, sampleMs } from '@iskorka/perf-kit';

import { loadGleamCompiler } from '../src/compiler.ts';
import type { CompileTarget } from '../src/compiler.ts';
import { hostGleamPath } from '../src/native-gleam.ts';
import { vendorPaths, vendoredPackageVersions } from '../src/vendor.ts';
import type { VendorManifest } from '../src/vendor.ts';

const repositoryRoot = path.resolve(fileURLToPath(new URL('../../..', import.meta.url)));
const runOptions = { suite: 'gleam-packages', baselinePath: fileURLToPath(new URL('./perf-baseline.json', import.meta.url)), repositoryRoot };
const runId = createRunId();
const startedAt = new Date().toISOString();
const record = createPerfRecorder(runOptions, runId);
const SAMPLES = 30;
const WARMUPS = 5;
const COMPILE_BUDGET_MS = 15;
const LUSTRE_TAB = 'import lustre/element\nimport lustre/element/html\n\npub fn main() {\n  element.to_string(html.div([], [element.text("hi")]))\n}\n';

/** A package store with lustre, as the app makes one: the vendored packages pinned, then `gleam add`. */
function lustreStore(root: string): CompileTarget[] {
  const manifest: VendorManifest = JSON.parse(readFileSync(vendorPaths.manifest, 'utf8'));
  const pins = Object.entries(vendoredPackageVersions(manifest)).map(([name, version]) => `${name} = "${version}"`);
  mkdirSync(path.join(root, 'src'), { recursive: true });
  writeFileSync(path.join(root, 'gleam.toml'), `name = "perf_store"\nversion = "1.0.0"\n\n[dependencies]\n${pins.join('\n')}\n`);
  const gleam = (...args: string[]): void => {
    execFileSync(hostGleamPath(), args, { cwd: root, stdio: 'pipe' });
  };
  gleam('add', 'lustre');
  gleam('build', '--target', 'javascript');
  try {
    gleam('build', '--target', 'erlang');
    return ['javascript', 'erlang'];
  } catch (error) {
    console.warn(`no Erlang build (erlc on PATH?), so no Erlang metric: ${error instanceof Error ? error.message : String(error)}`);
    return ['javascript'];
  }
}

const root = mkdtempSync(path.join(os.tmpdir(), 'iskorka-gleam-perf-'));
try {
  const targets = lustreStore(root);
  const compiler = await loadGleamCompiler(vendorPaths, { packages: root });
  for (const target of targets) {
    const failure = compiler.packagesFailure(target);
    if (failure !== undefined) throw new Error(`lustre would not load for ${target}:\n${failure}`);
    let edit = 0;
    const samples = await sampleMs(
      () => {
        // A new source each time, as typing gives.
        edit += 1;
        const result = compiler.compile(`${LUSTRE_TAB}// ${edit}\n`, target);
        if (!result.ok) throw new Error(result.error);
      },
      SAMPLES,
      WARMUPS,
    );
    record({ name: `compile a tab with lustre, ${target}`, unit: 'ms', samples, budget: COMPILE_BUDGET_MS });
  }
  compiler.dispose();
} finally {
  rmSync(root, { recursive: true, force: true });
}
assertHealthy(finishPerfRun(runOptions, runId, startedAt));
