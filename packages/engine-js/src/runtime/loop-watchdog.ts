import { HEARTBEAT_MS, HEARTBEAT_SLOT, LOOP_GUARD_SLOTS, TRIPPED_SLOT } from './loop-guard.ts';

export interface LoopWatchdog {
  /** Shared with the run worker (StartRunMessage.loopGuardBuffer). */
  buffer: SharedArrayBuffer;
  stop: () => void;
}

// Loop guard, the watching side: runs on a thread that is not
// blocked by the tab code (the engine host, a page's worker, or a test) and
// raises the shared flag when the run's heartbeat stalls for longer than the
// time limit. See loop-guard.ts.
export function startLoopWatchdog(timeMs: number, buffer = new SharedArrayBuffer(LOOP_GUARD_SLOTS * Int32Array.BYTES_PER_ELEMENT)): LoopWatchdog {
  const shared = new Int32Array(buffer);
  let lastBeat = Atomics.load(shared, HEARTBEAT_SLOT);
  let lastBeatAt = performance.now();
  const timer = setInterval(() => {
    const beat = Atomics.load(shared, HEARTBEAT_SLOT);
    const now = performance.now();
    if (beat !== lastBeat) {
      lastBeat = beat;
      lastBeatAt = now;
      Atomics.store(shared, TRIPPED_SLOT, 0);
    } else if (now - lastBeatAt > timeMs) {
      Atomics.store(shared, TRIPPED_SLOT, 1);
    }
  }, HEARTBEAT_MS);
  // A worker in a page has numeric timers and no event loop to keep alive.
  if (typeof timer === 'object') timer.unref();
  return { buffer, stop: () => clearInterval(timer) };
}
