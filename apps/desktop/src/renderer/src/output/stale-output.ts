import type { DroppedCount, Entry, RunErrorInfo, RunStatus } from '@iskorka/engine-protocol';

/** What the output shows: entries, the error and the per-line counts of what the engine dropped. */
export interface ShownOutput {
  entries: Entry[];
  error: RunErrorInfo | null;
  dropped: DroppedCount[];
}

/** What the current run has produced so far. */
export interface RunOutput extends ShownOutput {
  status: 'running' | RunStatus;
}

/** Which parts of the shown output are the previous run's (stale entries). */
export interface Staleness {
  lines: ReadonlySet<number>;
  unattributed: boolean;
  error: boolean;
  /** Why they are on screen: the run has not reached them yet, or the code does not parse. Null when nothing is stale. */
  reason: 'running' | 'syntax' | null;
}

export interface ComposedOutput extends ShownOutput {
  stale: Staleness;
}

const NO_LINES: ReadonlySet<number> = new Set();
export const NOTHING_STALE: Staleness = { lines: NO_LINES, unattributed: false, error: false, reason: null };

export const isStale = (stale: Staleness): boolean => stale.reason !== null;

const linesOf = (entries: readonly Entry[]): Set<number> => new Set(entries.flatMap((entry) => (entry.line === null ? [] : [entry.line])));

// The output while a run goes. A line keeps the previous run's entries, stale,
// until the run produces one for it; the run reruns the whole code, so even an
// unchanged line may come out different. Once the run ends, only its own
// output is left. A syntax error means nothing ran: what was on screen stays,
// stale, and the error is the current one.
export function composeOutput(previous: ShownOutput, run: RunOutput): ComposedOutput {
  if (run.error?.kind === 'syntax') {
    const anything = previous.entries.length > 0;
    return {
      entries: previous.entries,
      error: run.error,
      dropped: previous.dropped,
      stale: {
        lines: linesOf(previous.entries),
        unattributed: previous.entries.some((entry) => entry.line === null),
        error: false,
        reason: anything ? 'syntax' : null,
      },
    };
  }
  if (run.status !== 'running') return { entries: [...run.entries], error: run.error, dropped: run.dropped, stale: NOTHING_STALE };

  const reached = linesOf(run.entries);
  const printedUnattributed = run.entries.some((entry) => entry.line === null);
  const kept = previous.entries.filter((entry) => (entry.line === null ? !printedUnattributed : !reached.has(entry.line)));
  // A syntax error on screen was the code's, not a run's: it is not output to keep.
  const previousError = previous.error?.kind === 'syntax' ? null : previous.error;
  const errorStale = run.error === null && previousError !== null;
  const keptLines = linesOf(kept);
  const unattributed = kept.some((entry) => entry.line === null);
  const isKept = (line: number | null): boolean => (line === null ? unattributed : keptLines.has(line));
  const droppedLines = new Set(run.dropped.map((item) => item.line));
  const dropped = [...run.dropped, ...previous.dropped.filter((item) => isKept(item.line) && !droppedLines.has(item.line))];
  const anything = keptLines.size > 0 || unattributed || errorStale;
  return {
    entries: kept.length > 0 ? [...run.entries, ...kept] : [...run.entries],
    error: run.error ?? previousError,
    dropped,
    stale: { lines: keptLines, unattributed, error: errorStale, reason: anything ? 'running' : null },
  };
}
