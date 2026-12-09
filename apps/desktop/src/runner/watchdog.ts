// The loop guard's watchdog for the Browser environment's page:
// a worker the tab code cannot block, raising the shared flag when the page
// stops yielding for the time limit (engine-js loop-watchdog.ts).
import { startLoopWatchdog } from '@iskorka/engine-js/loop-watchdog';

self.onmessage = (event: MessageEvent<{ timeMs: number; buffer: SharedArrayBuffer }>) => {
  startLoopWatchdog(event.data.timeMs, event.data.buffer);
};
// Tells the page it can start the run: this thread is up.
self.postMessage('ready');
