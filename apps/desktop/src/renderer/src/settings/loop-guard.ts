import type { LoopGuard } from '@iskorka/engine-protocol';

import type { Settings } from '../../../shared/settings.ts';

/** The loop guard of a run request; undefined when the guard is off and only Stop is left. */
export function loopGuardOf({ loopGuardMode, loopGuardTimeMs, loopGuardIterations }: Settings): LoopGuard | undefined {
  if (loopGuardMode === 'off') return undefined;
  return {
    ...(loopGuardMode === 'time' || loopGuardMode === 'both' ? { timeMs: loopGuardTimeMs } : {}),
    ...(loopGuardMode === 'iterations' || loopGuardMode === 'both' ? { iterations: loopGuardIterations } : {}),
  };
}
