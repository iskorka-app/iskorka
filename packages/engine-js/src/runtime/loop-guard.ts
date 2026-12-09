import type { LoopGuard } from '@iskorka/engine-protocol';

// Loop guard, the run worker's side. The instrument wraps each
// loop as
//   { const enteredAt = enter(); let n = 0;
//     for (…) { if (++n > LIMIT || tripped[0] !== 0) trip(line, enteredAt, n); … } }
// In a normal run that branch is never taken, so V8 compiles it as a deopt
// point and the loop keeps its speed. A branch that was taken now and then (a
// check every 1024 iterations that read the clock) left a call in the loop and
// made a tight loop 4x slower: V8 then kept a module-level accumulator in
// memory instead of a register.
//
// Time is measured outside the blocked thread: the worker bumps a heartbeat
// whenever its event loop turns, and a watchdog in the engine host
// (loop-watchdog.ts) raises `tripped` when the heartbeat stalls for longer than
// the limit. So only time spent without yielding counts. The iteration limit
// counts the iterations of one run of the loop.

/** Int32 slots of the buffer a run worker shares with its watchdog. */
export const TRIPPED_SLOT = 0;
export const HEARTBEAT_SLOT = 1;
export const LOOP_GUARD_SLOTS = 2;

/** The worker's heartbeat while its event loop turns; the watchdog's resolution. */
export const HEARTBEAT_MS = 20;

declare global {
  // Read by the instrumented tab code through its prelude.
  var __iskorkaLoopGuard: LoopGuardRuntime | undefined;
}

// Runtime sources run through Node's strip-only TypeScript, so no parameter
// properties here.
export class LoopGuardError extends Error {
  readonly loopLine: number;

  constructor(message: string, loopLine: number) {
    super(message);
    this.name = 'LoopGuardError';
    this.loopLine = loopLine;
  }
}

export interface LoopGuardRuntime {
  /** Non-zero at TRIPPED_SLOT once the watchdog saw no yield for the time limit. */
  tripped: Int32Array;
  /** When a run of a loop began. */
  enter: () => number;
  /** Throws when the loop is past a limit; a false alarm returns and the loop goes on. */
  trip: (line: number, enteredAt: number, iterations: number) => void;
  /** Stops the heartbeat once the run is over; a worker kept for its values must not wake 50 times a second. */
  stop: () => void;
}

export function createLoopGuard({ timeMs, iterations: maxIterations }: LoopGuard, shared: Int32Array): LoopGuardRuntime {
  let lastBeatAt = performance.now();
  const heartbeat =
    timeMs === undefined
      ? undefined
      : setInterval(() => {
          lastBeatAt = performance.now();
          Atomics.add(shared, HEARTBEAT_SLOT, 1);
        }, HEARTBEAT_MS);
  // The heartbeat must not keep a finished run's worker alive. In a page a
  // timer is a number and has nothing to unref.
  if (typeof heartbeat === 'object') heartbeat.unref();
  // The stack starts at the loop: the guard's own frame is no code of the user's.
  const stopped = (message: string, line: number): LoopGuardError => {
    const error = new LoopGuardError(message, line);
    Error.captureStackTrace(error, trip);
    return error;
  };
  function trip(line: number, enteredAt: number, iterations: number): void {
    if (maxIterations !== undefined && iterations > maxIterations) {
      throw stopped(`loop made over ${maxIterations} iterations; the loop guard stopped it (Settings → Loop guard)`, line);
    }
    // The thread has not yielded for the limit; this loop is to blame only if
    // it ran through that whole stretch, not if other code blocked first.
    if (timeMs !== undefined && Atomics.load(shared, TRIPPED_SLOT) !== 0 && performance.now() - Math.max(enteredAt, lastBeatAt) > timeMs) {
      throw stopped(`loop ran for over ${timeMs} ms without yielding; the loop guard stopped it (Settings → Loop guard)`, line);
    }
  }
  return {
    tripped: shared,
    enter: () => performance.now(),
    trip,
    stop: () => clearInterval(heartbeat),
  };
}
