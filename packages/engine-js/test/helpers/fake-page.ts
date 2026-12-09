import { MessageChannel, Worker } from 'node:worker_threads';

import type { PageConnection, PageLink } from '../../src/host/page-executor.ts';
import { startLoopWatchdog } from '../../src/runtime/loop-watchdog.ts';
import type { LoopWatchdog } from '../../src/runtime/loop-watchdog.ts';
import type { PageOutbound } from '../../src/runtime/page-runtime.ts';

const PAGE_WORKER_URL = new URL('./fake-page-worker.ts', import.meta.url);

export interface FakePage extends PageLink {
  /** Documents loaded so far: one per run, plus resets without a run. */
  loads: () => number;
  dispose: () => Promise<void>;
}

// The page as the Browser environment's host drives it, with a worker thread
// for the document: terminating it is what Runtime.terminateExecution and a
// fresh document are to the real page.
export function createFakePage(): FakePage {
  let worker: Worker | undefined;
  let watchdog: LoopWatchdog | undefined;
  let fresh = false;
  let loads = 0;

  const stop = async (): Promise<void> => {
    watchdog?.stop();
    watchdog = undefined;
    const running = worker;
    worker = undefined;
    await running?.terminate();
  };

  const reset = async (): Promise<void> => {
    if (fresh) return;
    await stop();
    loads += 1;
    fresh = true;
  };

  return {
    reset,
    async freshPage(): Promise<PageConnection> {
      await reset();
      fresh = false;
      const { port1, port2 } = new MessageChannel();
      worker = new Worker(PAGE_WORKER_URL, { workerData: { port: port2 }, transferList: [port2] });
      worker.on('message', (message: { type: 'watch'; timeMs: number; buffer: SharedArrayBuffer }) => {
        watchdog = startLoopWatchdog(message.timeMs, message.buffer);
      });
      return {
        send: (message) => port1.postMessage(message),
        onMessage: (listener) => port1.on('message', (message: PageOutbound) => listener(message)),
        close: () => port1.close(),
      };
    },
    loads: () => loads,
    dispose: stop,
  };
}
