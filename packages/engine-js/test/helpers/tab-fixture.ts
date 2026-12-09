import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Worker } from 'node:worker_threads';

import type { InstrumentDiagnostic, ProbeSite } from '../../src/instrument/instrument.ts';
import type { ProbeRecord } from '../../src/runtime/probes.ts';
import { startLoopWatchdog } from '../../src/runtime/loop-watchdog.ts';
import { serializeError } from '../../src/runtime/worker-messages.ts';
import { toPlain } from './plain-value.ts';
import type { DroppedEntryCount, RunRequest, SerializedError, WorkerMessage } from '../../src/runtime/worker-messages.ts';

export type WorkingDirectoryPackageType = 'commonjs' | 'module' | 'none';

interface RunOutput {
  probes: ProbeSite[];
  records: PlainRecord[];
  diagnostics: InstrumentDiagnostic[];
  /** Latest running totals of dropped records. */
  dropped: DroppedEntryCount[];
}

/** A record whose value is plain JS (console records: the array of arguments). */
export type PlainRecord = Omit<ProbeRecord, 'value'> & { value: unknown };

/** Everything a run produced, collected until its worker exits on its own. */
export type RunReport = ({ status: 'ok'; result: unknown } & RunOutput) | ({ status: 'error' } & SerializedError & RunOutput);

export interface TabFixture {
  workingDirectory: string;
  packageStoreDirectory: string;
  cleanup: () => void;
}

const RUN_WORKER_URL = new URL('../../src/runtime/run-worker.ts', import.meta.url);

function writeFile(filePath: string, content: string): void {
  mkdirSync(path.dirname(filePath), { recursive: true });
  writeFileSync(filePath, content);
}

function writePackage(nodeModules: string, name: string, manifest: object, files: Record<string, string>): void {
  writeFile(path.join(nodeModules, name, 'package.json'), JSON.stringify({ name, version: '1.0.0', ...manifest }));
  for (const [file, content] of Object.entries(files)) writeFile(path.join(nodeModules, name, file), content);
}

// A working directory and a package store with tiny fake packages covering
// ESM, CommonJS, a package present in both places and a JSX runtime.
export function createTabFixture(packageType: WorkingDirectoryPackageType): TabFixture {
  const root = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'iskorka-s1-')));
  const workingDirectory = path.join(root, 'tab');
  const packageStoreDirectory = path.join(root, 'store');
  const tabModules = path.join(workingDirectory, 'node_modules');
  const storeModules = path.join(packageStoreDirectory, 'node_modules');

  if (packageType !== 'none') writeFile(path.join(workingDirectory, 'package.json'), JSON.stringify({ type: packageType }));
  writeFile(path.join(workingDirectory, 'local.ts'), 'export const localValue: number = 41;\n');
  writeFile(path.join(packageStoreDirectory, 'package.json'), JSON.stringify({ private: true }));

  const esm = { type: 'module', exports: './index.js' };
  writePackage(tabModules, 'shadowed-pkg', esm, { 'index.js': "export default 'working-directory';\n" });
  writePackage(storeModules, 'shadowed-pkg', esm, { 'index.js': "export default 'package-store';\n" });
  writePackage(storeModules, 'store-only-pkg', esm, { 'index.js': "export default 'store-only';\n" });
  writePackage(storeModules, 'cjs-pkg', { main: 'index.js' }, { 'index.js': "module.exports = { kind: 'commonjs' };\n" });
  writePackage(storeModules, 'throwing-pkg', esm, { 'index.js': "export default function explode() { throw new RangeError('deep inside'); }\n" });
  writePackage(storeModules, 'chatty-pkg', esm, { 'index.js': "export default function chat() { process.stdout.write('from library stdout\\n'); }\n" });
  writePackage(storeModules, 'noisy-pkg', esm, { 'index.js': "export default function noisy() { console.warn('from library'); return 1; }\n" });
  writePackage(storeModules, 'react', { type: 'module', exports: { './jsx-runtime': './jsx-runtime.js' } }, {
    'jsx-runtime.js': 'export const jsx = (type, props) => ({ type, props });\nexport const jsxs = jsx;\nexport const Fragment = "Fragment";\n',
  });

  return { workingDirectory, packageStoreDirectory, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

export function runInWorker(request: RunRequest): Promise<RunReport> {
  return new Promise((resolve) => {
    const worker = new Worker(RUN_WORKER_URL);
    // The engine host watches a run with a time limit; here the test does.
    const timeMs = request.loopGuard?.timeMs;
    const watchdog = timeMs === undefined ? undefined : startLoopWatchdog(timeMs);
    worker.postMessage({ type: 'start', request, ...(watchdog ? { loopGuardBuffer: watchdog.buffer } : {}) });
    const output: RunOutput = { probes: [], records: [], diagnostics: [], dropped: [] };
    let result: unknown;
    let error: SerializedError | undefined;
    worker.on('message', (message: WorkerMessage) => {
      if (message.type === 'instrumented') {
        output.probes = message.probes;
        output.diagnostics = message.diagnostics;
      } else if (message.type === 'records') {
        // Values become plain JS; console arguments become the record's value array.
        output.records.push(
          ...message.records.map((record) => ({ ...record, value: record.args ? record.args.map(toPlain) : toPlain(record.value) })),
        );
        if (message.dropped) output.dropped = message.dropped;
      }
      else if (message.type === 'evaluated') result = toPlain(message.result);
      else if (message.type === 'failed') error = message.error;
      // The run is over; a worker kept for value/expand would otherwise wait for the host forever.
      else if (message.type === 'idle') void worker.terminate();
    });
    worker.on('error', (uncaught) => {
      error ??= serializeError(uncaught);
    });
    worker.on('exit', () => {
      watchdog?.stop();
      resolve(error ? { status: 'error', ...error, ...output } : { status: 'ok', result, ...output });
    });
  });
}

// Imports a file with no hooks at all, to observe Node's default loader.
export function importWithDefaultLoader(fileUrl: string): Promise<RunReport> {
  const code = `
    const { parentPort } = process.getBuiltinModule('node:worker_threads');
    import(${JSON.stringify(fileUrl)}).then(
      (namespace) => parentPort.postMessage({ status: 'ok', result: namespace.localValue }),
      (error) => parentPort.postMessage({ status: 'error', name: error.name, code: error.code, message: error.message }),
    );
  `;
  return new Promise((resolve, reject) => {
    const worker = new Worker(code, { eval: true });
    worker.once('message', (report: RunReport) => {
      resolve(report);
      void worker.terminate();
    });
    worker.once('error', reject);
  });
}
