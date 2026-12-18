import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import type { ValueNode } from '@iskorka/engine-protocol';
import type { RunExecutor } from '@iskorka/engine-js/run-executor';
import type { WorkerMessage } from '@iskorka/engine-js/worker-messages';

import { loadGleamCompiler } from '../src/compiler.ts';
import type { GleamCompiler } from '../src/compiler.ts';
import { createGleamExecutor } from '../src/executor.ts';
import { hostGleamPath } from '../src/native-gleam.ts';
import { loadScriptParser } from '../src/script-parser.ts';
import { vendorPaths } from '../src/vendor.ts';

// A JavaScript tab that runs a package the native gleam built: fixture `points`,
// whose FFI takes the stdlib's classes, against the vendored stdlib's own
// sources as a path dependency, so no test needs hex.pm.

const FIXTURES = fileURLToPath(new URL('fixtures/packages/', import.meta.url));
const RUN_WORKER_URL = new URL('../src/run-worker.ts', import.meta.url);

const work = mkdtempSync(path.join(os.tmpdir(), 'iskorka-gleam-package-run-'));
let compiler: GleamCompiler;
let executor: RunExecutor;

beforeAll(async () => {
  cpSync(path.join(FIXTURES, 'points'), path.join(work, 'points'), { recursive: true });
  // The stdlib the app vendors, as the package gleam_stdlib 1.3.2.
  cpSync(vendorPaths.stdlibSources, path.join(work, 'gleam_stdlib', 'src'), { recursive: true });
  writeFileSync(path.join(work, 'gleam_stdlib', 'gleam.toml'), 'name = "gleam_stdlib"\nversion = "1.3.2"\n');
  const store = path.join(work, 'store');
  mkdirSync(path.join(store, 'src'), { recursive: true });
  writeFileSync(path.join(store, 'gleam.toml'), 'name = "store"\nversion = "1.0.0"\n\n[dependencies]\npoints = { path = "../points" }\ngleam_stdlib = { path = "../gleam_stdlib" }\n');
  execFileSync(hostGleamPath(), ['build', '--target', 'javascript'], { cwd: store, stdio: 'pipe' });

  compiler = await loadGleamCompiler(vendorPaths, { packages: store });
  const parser = await loadScriptParser();
  executor = createGleamExecutor({
    runWorkerUrl: RUN_WORKER_URL,
    parser,
    compile: async (module) => compiler.compile(module),
    vendor: vendorPaths,
    packagesDirectory: path.join(store, 'build', 'dev', 'javascript'),
  });
}, 60_000);

afterAll(() => {
  compiler.dispose();
  rmSync(work, { recursive: true, force: true });
});

/** The value of each probe of a run, by its line. */
function values(source: string): Promise<Map<number | undefined, ValueNode | undefined>> {
  const execution = executor.start({ workingDirectory: os.tmpdir(), packageStoreDirectory: os.tmpdir(), source });
  return new Promise((resolve, reject) => {
    const sites: Array<{ id: number; line: number }> = [];
    const byLine = new Map<number | undefined, ValueNode | undefined>();
    execution.onMessage((message: WorkerMessage) => {
      if (message.type === 'instrumented') sites.push(...message.probes);
      else if (message.type === 'records') for (const record of message.records) byLine.set(sites.find((site) => site.id === record.probeId)?.line, record.value);
      else if (message.type === 'failed') reject(new Error(message.error.message));
      else if (message.type === 'idle') {
        execution.terminate();
        resolve(byLine);
      }
    });
  });
}

describe('a JavaScript tab with a package', () => {
  // Two stdlibs would give the package's Some another class than the tab's,
  // and the tab's `case` would not match it.
  it("should share the stdlib with the package's FFI", async () => {
    const shown = await values('import points\nimport gleam/option.{None, Some}\ncase points.maybe_double(21) {\n  Some(x) -> x\n  None -> 0\n}');
    // A case shows its value on its last line.
    expect(shown.get(6)).toEqual({ kind: 'number', value: '42' });
  });

  it("should show the package's record as a Gleam record, from the one prelude", async () => {
    const shown = await values('import points\npoints.origin()');
    expect(shown.get(2)).toMatchObject({
      kind: 'object',
      typeName: 'Point',
      properties: [
        { key: 'x', value: { kind: 'number', value: '0' } },
        { key: 'y', value: { kind: 'number', value: '0' } },
      ],
    });
  });
});
