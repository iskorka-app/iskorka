// Messages between a run worker and its engine host. Kept apart from the
// worker entry, which starts running as soon as it is imported.
import type { Diagnostic, LoopGuard, RunErrorInfo, ValueExpansion, ValueNode } from '@iskorka/engine-protocol';

import type { ImportSite, ProbeSite } from '../instrument/instrument.ts';
import type { ProbeRecord } from './probes.ts';
import { restoreTabText } from './tab-text.ts';

/** Virtual file name of the tab code inside the working directory. */
export const ENTRY_FILENAME = '__entry__.tsx';

export interface RunRequest {
  workingDirectory: string;
  packageStoreDirectory: string;
  source: string;
  logpoints?: number[];
  loopGuard?: LoopGuard;
  /** Added to the worker's own copy of process.env before the tab code runs. */
  environment?: Record<string, string>;
}

export interface SerializedError extends RunErrorInfo {
  code?: string;
}

/** The host hands a run to a worker that is already loaded (possibly a warm spare). */
export interface StartRunMessage {
  type: 'start';
  request: RunRequest;
  /** Shared with the loop watchdog when the request has a time limit (runtime/loop-watchdog.ts). */
  loopGuardBuffer?: SharedArrayBuffer;
}

/** Host → run worker: open a handle of this run's values (protocol `value/expand`). */
export interface ExpandValueMessage {
  type: 'expand';
  id: number;
  handle: number;
  offset?: number;
  limit?: number;
}

export type HostMessage = StartRunMessage | ExpandValueMessage;

export interface DroppedEntryCount {
  /** Null for unattributed console output. */
  probeId: number | null;
  count: number;
}

/**
 * What a run worker tells its host, in order: `instrumented` once, then any
 * number of `records` batches, then `evaluated` or `failed` when the module
 * body settles. Timers may keep sending `records` after that. The run ends
 * with `idle` when the code has no work left; a worker that keeps values for
 * `value/expand` stays alive and answers `expand` with `expanded` (no
 * expansion for an unknown handle). A worker that dies (an uncaught error,
 * process.exit) ends the run by exiting instead.
 */
export type WorkerMessage =
  /** Diagnostics: the instrument's notes, or the Gleam compiler's errors and warnings. */
  | { type: 'instrumented'; probes: ProbeSite[]; diagnostics: Diagnostic[] }
  | { type: 'records'; records: ProbeRecord[]; dropped?: DroppedEntryCount[] }
  | { type: 'evaluated'; result: ValueNode }
  | { type: 'failed'; error: SerializedError }
  | { type: 'idle'; keepsValues: boolean }
  | { type: 'expanded'; id: number; expansion?: ValueExpansion };

// Matches `…/__entry__.tsx:LINE:COLUMN` in a source-mapped stack frame.
const ENTRY_FRAME = new RegExp(`${ENTRY_FILENAME.replace(/\./g, '\\.')}:(\\d+):(\\d+)`);

// The folders before the tab's file in a frame, spaces included (macOS keeps
// the profile in `Application Support`): `/…/drafts/<id>/__entry__.tsx:1:28`.
const ENTRY_FOLDERS = new RegExp(String.raw`(?:file://)?(?:[A-Za-z]:)?[/\\](?:[^()\n]*[/\\])?(?=${ENTRY_FILENAME.replace(/\./g, '\\.')}:\d+:\d+)`, 'g');
const INTERNAL_FRAME = /^\s+at .*\bnode:internal\//;

/**
 * The stack as the user reads it: the frames of the tab code and of what it
 * called, with the tab's file by its name only. The frames below the tab's
 * last one are the runner's (a loader, a timer queue), and Node's internals
 * are no code of the user's either.
 */
export function tabStack(stack: string): string {
  const lines = stack.replace(ENTRY_FOLDERS, '').split('\n');
  const lastTabFrame = lines.findLastIndex((line) => ENTRY_FRAME.test(line));
  return (lastTabFrame === -1 ? lines : lines.slice(0, lastTabFrame + 1)).filter((line) => !INTERNAL_FRAME.test(line)).join('\n');
}

/**
 * Position of the first stack frame inside the tab code: for an error thrown
 * in a library, that is the tab line that called into it.
 */
export function tabPositionFromStack(stack: string | undefined): { line: number; column: number } | undefined {
  const match = stack ? ENTRY_FRAME.exec(stack) : null;
  return match ? { line: Number(match[1]), column: Number(match[2]) - 1 } : undefined;
}

interface PositionedError extends Error {
  position: { line: number; column: number };
}

function isSyntaxError(error: Error): error is PositionedError {
  return error.name === 'InstrumentSyntaxError' && 'position' in error;
}

// The guard throws from inside the loop body; the loop's own line is the useful one.
function isLoopGuardError(error: Error): error is Error & { loopLine: number } {
  return error.name === 'LoopGuardError' && typeof (error as { loopLine?: unknown }).loopLine === 'number';
}

// An import that fails fails in the loader, with no frame of the tab code in
// its stack; the error names the specifier (runtime/module-hooks.ts), and the
// first line that imports it is where the user looks.
function importLine(error: Error, imports: readonly ImportSite[]): { line: number } | undefined {
  const { specifier } = error as { specifier?: unknown };
  const site = typeof specifier === 'string' ? imports.find((candidate) => candidate.specifier === specifier) : undefined;
  return site ? { line: site.line } : undefined;
}

/**
 * `probes` of the run let a V8 message that names a probe helper name the tab
 * code instead (runtime/tab-text.ts); `imports` place a failed import on its line.
 */
export function serializeError(error: unknown, probes: readonly ProbeSite[] = [], imports: readonly ImportSite[] = []): SerializedError {
  if (!(error instanceof Error)) return { kind: 'runtime', name: 'NonError', message: String(error) };
  const base = { name: error.name, code: (error as NodeJS.ErrnoException).code, message: error.message, stack: error.stack };
  // The user sees a plain SyntaxError; `kind` already tells it apart from a thrown one.
  if (isSyntaxError(error)) return { kind: 'syntax', ...base, name: 'SyntaxError', ...error.position };
  if (isLoopGuardError(error)) return { kind: 'runtime', ...base, ...(error.stack === undefined ? {} : { stack: tabStack(error.stack) }), line: error.loopLine };
  const position = tabPositionFromStack(error.stack) ?? importLine(error, imports);
  const message = restoreTabText(error.message, position?.line, probes);
  return { kind: 'runtime', ...base, message, ...(error.stack === undefined ? {} : { stack: tabStack(error.stack.replace(error.message, message)) }), ...position };
}
