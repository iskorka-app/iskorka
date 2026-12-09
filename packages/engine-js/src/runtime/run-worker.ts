import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { parentPort } from 'node:worker_threads';

import { instrument } from '../instrument/instrument.ts';
import type { ImportSite, ProbeSite } from '../instrument/instrument.ts';
import { LOOP_GUARD_SLOTS, createLoopGuard } from './loop-guard.ts';
import type { LoopGuardRuntime } from './loop-guard.ts';
import { registerTabModuleHooks } from './module-hooks.ts';
import { createProbeRuntime } from './probes.ts';
import { ValueRegistry, expandValue, serializeValue, setErrorTextRestorer } from './serialize.ts';
import { restoreTabText } from './tab-text.ts';
import { ENTRY_FILENAME, serializeError, tabPositionFromStack } from './worker-messages.ts';
import type { HostMessage, StartRunMessage, WorkerMessage } from './worker-messages.ts';

/** Where the instrumented tab code finds the probe runtime and the loop guard. */
const PROBE_RUNTIME_GLOBAL = '__iskorkaProbes';
const LOOP_GUARD_GLOBAL = '__iskorkaLoopGuard';

/** Objects behind this run's handles; a worker serves one run. */
const registry = new ValueRegistry();

async function run({ request, loopGuardBuffer }: StartRunMessage, post: (message: WorkerMessage) => void): Promise<void> {
  const runtime = createProbeRuntime(
    (records, dropped) =>
      post({
        type: 'records',
        records,
        ...(dropped ? { dropped: [...dropped].map(([probeId, count]) => ({ probeId, count })) } : {}),
      }),
    registry,
  );
  globalThis.__iskorkaProbes = runtime;
  // A worker has its own copy of process.env and serves one run, so a variable
  // removed since the last run is simply not set here.
  if (request.environment) Object.assign(process.env, request.environment);
  let loopGuard: LoopGuardRuntime | undefined;
  if (request.loopGuard) {
    // Without a watchdog (no time limit) nothing ever raises the flag.
    const shared = new Int32Array(loopGuardBuffer ?? new SharedArrayBuffer(LOOP_GUARD_SLOTS * Int32Array.BYTES_PER_ELEMENT));
    loopGuard = createLoopGuard(request.loopGuard, shared);
    globalThis.__iskorkaLoopGuard = loopGuard;
  }
  // The event loop has emptied: the code has no work left, so the run is over.
  process.once('beforeExit', () => {
    runtime.flush();
    loopGuard?.stop();
    const keepsValues = registry.size > 0;
    post({ type: 'idle', keepsValues });
    // Values with handles stay reachable for value/expand until the host replaces this run.
    if (keepsValues) port.ref();
  });
  runtime.captureLibraryConsole();
  runtime.captureProcessOutput();
  // An uncaught error kills the worker; send what was recorded before it.
  process.on('uncaughtExceptionMonitor', () => runtime.flush());
  process.setSourceMapsEnabled(true);

  const entryPath = path.join(request.workingDirectory, ENTRY_FILENAME);
  const entryUrl = pathToFileURL(entryPath).href;
  let probes: ProbeSite[] = [];
  let imports: ImportSite[] = [];
  try {
    const instrumented = instrument(request.source, {
      filename: entryPath,
      runtimeGlobal: PROBE_RUNTIME_GLOBAL,
      provideRequire: true,
      logpoints: request.logpoints,
      ...(request.loopGuard
        ? { loopGuard: { runtimeGlobal: LOOP_GUARD_GLOBAL, time: request.loopGuard.timeMs !== undefined, iterations: request.loopGuard.iterations } }
        : {}),
    });
    ({ probes, imports } = instrumented);
    setErrorTextRestorer((message, stack) => restoreTabText(message, tabPositionFromStack(stack)?.line, probes));
    // A later uncaught error (a timer's, a rejection's) reaches the host as
    // the worker's 'error' event, by another way than the messages: a busy
    // host can get it before the probes posted below. The tab's code goes
    // back into its message here, so the host needs no probes for it.
    process.on('uncaughtExceptionMonitor', (error) => {
      if (!(error instanceof Error)) return;
      const message = restoreTabText(error.message, tabPositionFromStack(error.stack)?.line, probes);
      if (message === error.message) return;
      if (error.stack !== undefined) error.stack = error.stack.replace(error.message, message);
      error.message = message;
    });
    post({ type: 'instrumented', probes, diagnostics: instrumented.diagnostics });
    registerTabModuleHooks({
      workingDirectory: request.workingDirectory,
      packageStoreDirectory: request.packageStoreDirectory,
      entryUrl,
      entryCode: instrumented.code,
    });
    const namespace: { result?: unknown } = await import(entryUrl);
    runtime.flush();
    post({ type: 'evaluated', result: serializeValue(namespace.result) });
  } catch (error) {
    runtime.flush();
    post({ type: 'failed', error: serializeError(error, probes, imports) });
  }
}

if (parentPort === null) {
  throw new Error('run-worker must be started as a worker thread');
}
const port = parentPort;
const post = (outgoing: WorkerMessage): void => port.postMessage(outgoing);
// Everything above is loaded before the run arrives, so a warm spare worker
// starts the run without paying for module loading. Once the run starts, the
// port stops keeping the worker alive: the run ends when the code has no work
// left, while `expand` can still be answered between the code's tasks.
port.on('message', (message: HostMessage) => {
  if (message.type === 'start') {
    port.unref();
    void run(message, post);
    return;
  }
  const expansion = expandValue(registry, message.handle, message.offset, message.limit);
  post({ type: 'expanded', id: message.id, ...(expansion ? { expansion } : {}) });
});
