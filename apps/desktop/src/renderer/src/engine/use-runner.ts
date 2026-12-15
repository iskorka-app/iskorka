import { useCallback, useEffect, useRef, useState } from 'react';

import { ErrorCodes, Methods, PROTOCOL_VERSION, createConnection, domPortTransport } from '@iskorka/engine-protocol';
import type {
  Connection,
  Diagnostic,
  DroppedCount,
  Entry,
  LoopGuard,
  RunDiagnosticsParams,
  RunEntriesParams,
  RunErrorParams,
  RunResult,
  RunStatus,
  ValueExpandParams,
  ValueExpansion,
} from '@iskorka/engine-protocol';

import type { Environment } from '../../../shared/drafts.ts';
import { NOTHING_STALE, composeOutput } from '../output/stale-output.ts';
import type { RunOutput, ShownOutput, Staleness } from '../output/stale-output.ts';
import { requestEnginePort } from './engine-port.ts';

export type RunError = RunErrorParams['error'];

export interface RunnerState {
  status: 'idle' | 'running' | RunStatus;
  /** The latest run that showed output; a stale entry's own run is `runOf(entry)`. */
  runId: string | null;
  /** The run started last, whatever it showed: output of any other run is the previous run's. */
  latestRunId: string | null;
  entries: Entry[];
  /** What on screen is an earlier run's: the run has not reached it yet, or the code does not parse. */
  stale: Staleness;
  error: RunError | null;
  /** Entries the engine dropped per line because of its limits. */
  dropped: DroppedCount[];
  /** What the engine says about lines of the code: compiler warnings (BEAM), notes of its instrumentation. */
  diagnostics: Diagnostic[];
  /** When the running run started (Date.now()); null when no run goes. */
  startedAt: number | null;
  /** How long the last run went before the user stopped it; null unless it was stopped. */
  stoppedAfterMs: number | null;
}

/** What a run needs from the draft. */
export interface RunInput {
  code: string;
  /** 1-based lines with a logpoint. */
  logpoints: readonly number[];
  loopGuard?: LoopGuard;
}

export interface Runner {
  state: RunnerState;
  run: (input: RunInput) => void;
  stop: () => void;
  /** The run an entry or error came from: value handles are per run, and stale output sits beside the current run's. */
  runOf: (output: Entry | RunError) => string | null;
  /** Opens a value handle of a run (protocol value/expand); rejects when its values are gone or no answer comes. */
  expand: (params: ValueExpandParams) => Promise<ValueExpansion>;
}

/** A getter can loop forever in the kept run; the client gives up and says so. */
export const EXPAND_TIMEOUT_MS = 5000;

export class ExpandTimeoutError extends Error {
  constructor() {
    super(`no answer in ${EXPAND_TIMEOUT_MS / 1000} s`);
    this.name = 'ExpandTimeoutError';
  }
}

interface CurrentRun {
  runId: string;
  requestId: number;
  entries: Entry[];
  error: RunError | null;
  dropped: DroppedCount[];
  diagnostics: Diagnostic[];
  /** Running until the engine answers the run; a page keeps sending entries after that (Browser). */
  status: RunOutput['status'];
  /** What was on screen when the run started; its lines stay, stale, until the run reaches them. */
  previous: ShownOutput;
  startedAt: number;
  stopRequested: boolean;
}

const IDLE_STATE: RunnerState = {
  status: 'idle',
  runId: null,
  latestRunId: null,
  entries: [],
  stale: NOTHING_STALE,
  error: null,
  dropped: [],
  diagnostics: [],
  startedAt: null,
  stoppedAfterMs: null,
};



// The previous run's entries stay on screen, stale, until the new run
// produces output for their lines or ends (output/stale-output.ts). Each draft has its
// own engine host; it is stopped when the draft's runner unmounts. What a host
// showed goes with it: a new host is another engine, which may say nothing
// for long (a silent endless run), and the old values' handles were its.
export interface RunnerOptions {
  /** False keeps the draft without an engine host; runs asked for meanwhile wait and start once it connects. */
  connect?: boolean;
}

/** Each draft has its own engine host; a new working folder or environment starts a new host. */
export function useRunner(draftId: string, workingDirectory: string | undefined, environment: Environment, { connect = true }: RunnerOptions = {}): Runner {
  const [state, setState] = useState<RunnerState>(IDLE_STATE);
  const connectionRef = useRef<Connection | null>(null);
  const currentRef = useRef<CurrentRun | null>(null);
  const pendingInputRef = useRef<RunInput | null>(null);
  const runCounterRef = useRef(0);
  const shownRef = useRef<ShownOutput>(IDLE_STATE);
  shownRef.current = state;
  const outputRunsRef = useRef(new WeakMap<Entry | RunError, string>());

  const show = useCallback((current: CurrentRun, status: RunOutput['status']) => {
    const { entries, error, dropped, diagnostics } = current;
    const output = composeOutput(current.previous, { entries, error, dropped, status });
    // A syntax error ran nothing: the values on screen are still the earlier run's.
    setState((previous) => ({
      ...output,
      status,
      runId: error?.kind === 'syntax' ? previous.runId : current.runId,
      latestRunId: current.runId,
      diagnostics,
      startedAt: status === 'running' ? current.startedAt : null,
      stoppedAfterMs: status === 'stopped' && current.stopRequested ? Date.now() - current.startedAt : null,
    }));
  }, []);

  const startRun = useCallback(
    (connection: Connection, { code, logpoints, loopGuard }: RunInput) => {
      runCounterRef.current += 1;
      const runId = `run-${runCounterRef.current}`;
      const request = connection.sendRequest<RunResult>(Methods.run, {
        runId,
        code,
        ...(logpoints.length > 0 ? { logpoints: [...logpoints] } : {}),
        ...(loopGuard ? { loopGuard } : {}),
      });
      const { entries, error, dropped } = shownRef.current;
      const current: CurrentRun = {
        runId,
        requestId: request.id,
        entries: [],
        error: null,
        dropped: [],
        diagnostics: [],
        status: 'running',
        previous: { entries, error, dropped },
        startedAt: Date.now(),
        stopRequested: false,
      };
      currentRef.current = current;
      // Everything on screen is stale from the start: the run reruns the whole code.
      show(current, 'running');
      request.result.then(
        (result) => {
          current.status = result.status;
          if (currentRef.current === current) show(current, result.status);
        },
        (error: unknown) => {
          // A closed tab (or a new engine host) drops its connection; its pending run ends without an answer.
          if (connectionRef.current === connection) console.error('run request failed', error);
        },
      );
    },
    [show],
  );

  useEffect(() => {
    if (!connect) return;
    let disposed = false;
    const request = requestEnginePort(draftId, workingDirectory, environment);
    void request.port.then(async (port) => {
      if (disposed) {
        port.close();
        return;
      }
      const connection = createConnection(domPortTransport(port));
      connection.onNotification(Methods.runEntries, (params: RunEntriesParams) => {
        const current = currentRef.current;
        if (current?.runId !== params.runId) return;
        for (const entry of params.entries) outputRunsRef.current.set(entry, params.runId);
        current.entries.push(...params.entries);
        if (params.dropped) current.dropped = params.dropped;
        show(current, current.status);
      });
      connection.onNotification(Methods.runError, (params: RunErrorParams) => {
        const current = currentRef.current;
        if (current?.runId !== params.runId) return;
        outputRunsRef.current.set(params.error, params.runId);
        current.error = params.error;
        show(current, current.status);
      });
      connection.onNotification(Methods.runDiagnostics, (params: RunDiagnosticsParams) => {
        const current = currentRef.current;
        if (current?.runId !== params.runId) return;
        // A BEAM run says "none" after each run: nothing to draw again for it.
        if (params.diagnostics.length === 0 && current.diagnostics.length === 0) return;
        current.diagnostics = params.diagnostics;
        show(current, current.status);
      });
      // An engine that cannot run here (no Elixir) refuses initialize but still
      // answers each run with why, which the tab shows: the connection stays.
      await connection.sendRequest(Methods.initialize, { protocolVersion: PROTOCOL_VERSION }).result.catch((error: unknown) => {
        if ((error as { code?: unknown }).code !== ErrorCodes.engineUnavailable) console.error('cannot initialize the engine', error);
      });
      if (disposed) {
        connection.dispose();
        return;
      }
      connectionRef.current = connection;
      if (pendingInputRef.current !== null) startRun(connection, pendingInputRef.current);
      pendingInputRef.current = null;
    });
    return () => {
      disposed = true;
      request.cancel();
      connectionRef.current?.dispose();
      connectionRef.current = null;
      currentRef.current = null;
      setState(IDLE_STATE);
      window.iskorka.disconnectEngine(draftId);
    };
  }, [draftId, workingDirectory, environment, connect, show, startRun]);

  const run = useCallback(
    (input: RunInput) => {
      const connection = connectionRef.current;
      if (connection) startRun(connection, input);
      else pendingInputRef.current = input;
    },
    [startRun],
  );

  const stop = useCallback(() => {
    const current = currentRef.current;
    if (!current) return;
    current.stopRequested = true;
    connectionRef.current?.sendNotification(Methods.cancelRequest, { id: current.requestId });
  }, []);

  const runOf = useCallback((output: Entry | RunError) => outputRunsRef.current.get(output) ?? null, []);

  const expand = useCallback((params: ValueExpandParams): Promise<ValueExpansion> => {
    const connection = connectionRef.current;
    if (!connection) return Promise.reject(new Error('the engine is not connected'));
    const answer = connection.sendRequest<ValueExpansion>(Methods.valueExpand, params).result;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new ExpandTimeoutError()), EXPAND_TIMEOUT_MS);
    });
    return Promise.race([answer, timeout]).finally(() => clearTimeout(timer));
  }, []);

  return { state, run, stop, runOf, expand };
}
