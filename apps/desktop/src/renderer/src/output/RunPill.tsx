import { useEffect, useState } from 'react';
import { Square } from 'lucide-react';

import type { RunnerState } from '../engine/use-runner.ts';
import { isStale } from './stale-output.ts';
import { useHeld } from '../engine/use-held.ts';

/** How long "Stopped after …" stays after the user stops a run. */
export const STOPPED_NOTE_MS = 2500;
const TICK_MS = 100;
/** The dot blinks off and on this often; a CSS animation would repaint the window every frame for as long as a run goes. */
const BLINK_MS = 500;
const TENTHS_UNTIL_MS = 10_000;

/** 1.2 s under ten seconds, then whole seconds. */
export function formatSeconds(ms: number): string {
  return ms < TENTHS_UNTIL_MS ? `${(ms / 1000).toFixed(1)} s` : `${Math.round(ms / 1000)} s`;
}

/** Milliseconds since `since`, ticking while it is set. */
function useElapsed(since: number | null): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (since === null) return undefined;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), TICK_MS);
    return () => clearInterval(timer);
  }, [since]);
  return since === null ? 0 : Math.max(0, now - since);
}

/** The stopped run's duration for a while after the stop, then null. */
function useStoppedNote(stoppedAfterMs: number | null): number | null {
  const [note, setNote] = useState<number | null>(null);
  useEffect(() => {
    setNote(stoppedAfterMs);
    if (stoppedAfterMs === null) return undefined;
    const timer = setTimeout(() => setNote(null), STOPPED_NOTE_MS);
    return () => clearTimeout(timer);
  }, [stoppedAfterMs]);
  return note;
}

interface RunPillProps {
  state: RunnerState;
  onStop: () => void;
}

// Says what the output is while it is not the current run's: a run goes (and
// the dimmed lines are the previous run's), or the code does not parse. Either
// only once it has lasted a moment, so typing does not flash it.
export function RunPill({ state, onStop }: RunPillProps) {
  const running = state.status === 'running';
  const elapsed = useElapsed(running ? state.startedAt : null);
  const stopped = useStoppedNote(state.stoppedAfterMs);
  const longRun = useHeld(running);
  const longSyntaxError = useHeld(state.stale.reason === 'syntax');
  if (longRun) {
    return (
      <div className="run-pill" role="status" data-testid="run-pill" data-state="running">
        <span className={Math.floor(elapsed / BLINK_MS) % 2 === 1 ? 'run-pill-dot run-pill-dot-off' : 'run-pill-dot'} aria-hidden="true" />
        <span className="run-pill-text">
          {isStale(state.stale) ? 'Previous run · ' : ''}running · {formatSeconds(elapsed)}
        </span>
        <button type="button" className="run-pill-stop" aria-label="Stop" title="Stop" data-testid="run-pill-stop" onMouseDown={(event) => event.preventDefault()} onClick={onStop}>
          <Square size={12} strokeWidth={2} />
        </button>
      </div>
    );
  }
  if (longSyntaxError) {
    return (
      <div className="run-pill run-pill-quiet" role="status" data-testid="run-pill" data-state="syntax">
        Previous run · the code doesn't parse
      </div>
    );
  }
  if (stopped !== null) {
    return (
      <div className="run-pill run-pill-quiet" role="status" data-testid="run-pill" data-state="stopped">
        Stopped after {formatSeconds(stopped)}
      </div>
    );
  }
  return null;
}
