import { Worker } from 'node:worker_threads';

import { startLoopWatchdog } from '../runtime/loop-watchdog.ts';
import type { ExpandValueMessage, RunRequest, StartRunMessage, WorkerMessage } from '../runtime/worker-messages.ts';

/**
 * One run, wherever its code executes: it reports the run with the messages a
 * run worker sends (runtime/worker-messages.ts), in the same order, and keeps
 * its values for `expand` until it is terminated.
 */
export interface RunExecution {
  onMessage: (listener: (message: WorkerMessage) => void) => void;
  /** The code's execution context failed outside the run's own reporting (a worker error event). */
  onCrash: (listener: (error: unknown) => void) => void;
  /** The execution context is gone, with the values: no more messages, no expansions. */
  onExit: (listener: () => void) => void;
  expand: (message: ExpandValueMessage) => void;
  /** The run is over but keeps values for `expand`: it must not keep the host process alive. */
  release: () => void;
  terminate: () => void;
}

/** Where the engine host's runs execute: a worker thread for Node, the tab's page for Browser. */
export interface RunExecutor {
  /** Environments the host declares on `initialize`. */
  environments: string[];
  start: (request: RunRequest) => RunExecution;
}

// Node: each run in a fresh worker so nothing carries over between runs. A
// warm spare worker with the runtime already loaded is kept ready, so a run
// (and the run after a stop) does not wait for module loading.
export function createWorkerExecutor(runWorkerUrl: URL): RunExecutor {
  let spare: Worker | undefined;

  const prepareSpare = (): void => {
    const worker = new Worker(runWorkerUrl);
    // An idle spare must not keep the host process alive.
    worker.unref();
    worker.once('exit', () => {
      if (spare === worker) spare = undefined;
    });
    spare = worker;
  };

  const takeWorker = (): Worker => {
    const worker = spare ?? new Worker(runWorkerUrl);
    worker.ref();
    prepareSpare();
    return worker;
  };

  prepareSpare();

  return {
    environments: ['node'],
    start(request) {
      const worker = takeWorker();
      const timeMs = request.loopGuard?.timeMs;
      const watchdog = timeMs === undefined ? undefined : startLoopWatchdog(timeMs);
      const start: StartRunMessage = { type: 'start', request, ...(watchdog ? { loopGuardBuffer: watchdog.buffer } : {}) };
      worker.postMessage(start);
      // The run is over once the code has no work left or the worker is gone.
      worker.on('message', (message: WorkerMessage) => {
        if (message.type === 'idle') watchdog?.stop();
      });
      worker.once('exit', () => watchdog?.stop());
      return {
        onMessage: (listener) => worker.on('message', listener),
        onCrash: (listener) => worker.on('error', listener),
        onExit: (listener) => worker.on('exit', listener),
        expand: (message) => worker.postMessage(message),
        release: () => worker.unref(),
        terminate: () => void worker.terminate(),
      };
    },
  };
}
