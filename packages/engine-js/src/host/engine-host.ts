import { performance } from 'node:perf_hooks';

import { ErrorCodes, Methods, PROTOCOL_VERSION, ResponseError, createConnection } from '@iskorka/engine-protocol';
import type {
  CancelParams,
  Connection,
  DroppedCount,
  EngineCapabilities,
  Entry,
  InitializeResult,
  RunParams,
  RunResult,
  RunStatus,
  Transport,
  ValueExpandParams,
  ValueExpansion,
} from '@iskorka/engine-protocol';

import type { ProbeSite } from '../instrument/instrument.ts';
import type { ProbeRecord } from '../runtime/probes.ts';
import { serializeError } from '../runtime/worker-messages.ts';
import type { DroppedEntryCount, ExpandValueMessage, RunRequest, WorkerMessage } from '../runtime/worker-messages.ts';
import { createWorkerExecutor } from './run-executor.ts';
import type { RunExecutor } from './run-executor.ts';

interface HostSettings {
  workingDirectory: string;
  packageStoreDirectory: string;
  /** Environment variables for the tab code's `process.env`, read when each run starts (the app's global variables). */
  environment?: () => Readonly<Record<string, string>>;
}

/** What a host of another language (Gleam) says it is: its runs go through the same host. */
export interface EngineIdentity {
  id: string;
  languages: string[];
  magicComments: EngineCapabilities['magicComments'];
  loopGuard: boolean;
}

/** Runs execute in run workers (Node), from this entry (source in tests, a bundled file in the app), or with another executor. */
export type EngineHostOptions = HostSettings & { identity?: EngineIdentity } & ({ runWorkerUrl: URL } | { executor: RunExecutor });

const ENGINE_VERSION = '0.0.0';
const JS_IDENTITY: EngineIdentity = { id: 'js', languages: ['typescript', 'javascript'], magicComments: { line: '//?', inline: '/*?*/' }, loopGuard: true };

const initializeResult = (environments: string[], identity: EngineIdentity): InitializeResult => ({
  protocolVersion: PROTOCOL_VERSION,
  engine: { id: identity.id, version: ENGINE_VERSION },
  capabilities: {
    languages: identity.languages,
    environments,
    ...(identity.magicComments ? { magicComments: identity.magicComments } : {}),
    logpoints: true,
    loopGuard: identity.loopGuard,
    lazyValues: true,
    cancel: 'terminate',
  },
});

const expiredValues = (): ResponseError => new ResponseError(ErrorCodes.valueExpired, 'the values of this run are gone: a newer run replaced it, or it was stopped');

/** The latest run of the tab: still running, or over and keeping its values for value/expand. */
interface CurrentRun {
  runId: string;
  requestId: number;
  /** True until the run's response is sent. */
  isRunning: () => boolean;
  /** Ends the run (with this status if it is still running) and drops its values. */
  end: (status: Extract<RunStatus, 'stopped' | 'superseded'>) => void;
  expand: (params: ValueExpandParams) => Promise<ValueExpansion>;
}

// One host serves one tab: a single current run at a time, each in a fresh
// execution context (run-executor.ts) so nothing carries over between runs. A
// run that is over keeps its context while its previews have handles, until
// the next run replaces it.
export function startEngineHost(transport: Transport, options: EngineHostOptions): Connection {
  const connection = createConnection(transport);
  const executor = 'executor' in options ? options.executor : createWorkerExecutor(options.runWorkerUrl);
  let current: CurrentRun | undefined;

  const startRun = (params: RunParams, requestId: number, respond: (result: RunResult) => void): CurrentRun => {
    const startedAt = performance.now();
    const request: RunRequest = {
      workingDirectory: options.workingDirectory,
      packageStoreDirectory: options.packageStoreDirectory,
      source: params.code,
      logpoints: params.logpoints,
      loopGuard: params.loopGuard,
      ...(options.environment ? { environment: { ...options.environment() } } : {}),
    };
    const execution = executor.start(request);
    const probes = new Map<number, ProbeSite>();
    let failed = false;
    let forcedStatus: RunStatus | undefined;
    let running = true;
    let alive = true;
    let nextExpandId = 1;
    const pendingExpands = new Map<number, { resolve: (expansion: ValueExpansion) => void; reject: (error: ResponseError) => void }>();

    // The run ends once: on `idle` (the code has no work left) or when its context is gone, whichever is first.
    const finish = (): void => {
      if (!running) return;
      running = false;
      respond({ status: forcedStatus ?? (failed ? 'failed' : 'completed'), durationMs: Math.round(performance.now() - startedAt) });
    };

    const toEntries = (records: ProbeRecord[]): Entry[] =>
      records.flatMap((record): Entry[] => {
        // Console output has args; a probe a value; output that shows a value after a label (Gleam's echo) has both.
        const payload = {
          ...(record.level ? { level: record.level } : {}),
          ...(record.args ? { args: record.args } : {}),
          ...(record.value || !record.args ? { value: record.value } : {}),
        };
        if (record.probeId === null) return [{ line: null, source: 'console', ...payload }];
        const probe = probes.get(record.probeId);
        return probe ? [{ line: probe.line, source: probe.kind, ...payload }] : [];
      });

    const toDropped = (dropped: DroppedEntryCount[]): DroppedCount[] => {
      const perLine = new Map<number | null, number>();
      for (const { probeId, count } of dropped) {
        const line = probeId === null ? null : probes.get(probeId)?.line;
        if (line !== undefined) perLine.set(line, (perLine.get(line) ?? 0) + count);
      }
      return [...perLine].map(([line, count]) => ({ line, count }));
    };

    execution.onMessage((message: WorkerMessage) => {
      if (forcedStatus) return;
      if (message.type === 'expanded') {
        const pending = pendingExpands.get(message.id);
        pendingExpands.delete(message.id);
        if (message.expansion) pending?.resolve(message.expansion);
        else pending?.reject(expiredValues());
        return;
      }
      if (message.type === 'idle') {
        finish();
        if (message.keepsValues) execution.release();
        return;
      }
      if (message.type === 'instrumented') {
        for (const probe of message.probes) probes.set(probe.id, probe);
        if (message.diagnostics.length > 0) {
          connection.sendNotification(Methods.runDiagnostics, { runId: params.runId, diagnostics: message.diagnostics });
        }
      } else if (message.type === 'records') {
        connection.sendNotification(Methods.runEntries, {
          runId: params.runId,
          entries: toEntries(message.records),
          ...(message.dropped ? { dropped: toDropped(message.dropped) } : {}),
        });
      } else if (message.type === 'failed') {
        failed = true;
        connection.sendNotification(Methods.runError, { runId: params.runId, error: message.error });
      }
    });
    execution.onCrash((error) => {
      failed = true;
      if (!forcedStatus) connection.sendNotification(Methods.runError, { runId: params.runId, error: serializeError(error, [...probes.values()]) });
    });
    execution.onExit(() => {
      alive = false;
      for (const pending of pendingExpands.values()) pending.reject(expiredValues());
      pendingExpands.clear();
      if (current?.requestId === requestId) current = undefined;
      finish();
    });

    return {
      runId: params.runId,
      requestId,
      isRunning: () => running,
      end(status) {
        if (running) forcedStatus ??= status;
        execution.terminate();
      },
      expand({ handle, offset, limit }) {
        if (!alive) return Promise.reject(expiredValues());
        const id = nextExpandId;
        nextExpandId += 1;
        const message: ExpandValueMessage = { type: 'expand', id, handle, ...(offset === undefined ? {} : { offset }), ...(limit === undefined ? {} : { limit }) };
        return new Promise<ValueExpansion>((resolve, reject) => {
          pendingExpands.set(id, { resolve, reject });
          execution.expand(message);
        });
      },
    };
  };

  connection.onRequest(Methods.initialize, (): InitializeResult => initializeResult(executor.environments, options.identity ?? JS_IDENTITY));

  connection.onRequest(Methods.run, (params: RunParams, context) => {
    current?.end('superseded');
    return new Promise<RunResult>((resolve) => {
      current = startRun(params, context.id, resolve);
    });
  });

  connection.onNotification(Methods.cancelRequest, (params: CancelParams) => {
    if (current?.requestId === params.id && current.isRunning()) current.end('stopped');
  });

  connection.onRequest(Methods.valueExpand, (params: ValueExpandParams): Promise<ValueExpansion> => {
    if (current?.runId !== params.runId) throw expiredValues();
    return current.expand(params);
  });

  return connection;
}
