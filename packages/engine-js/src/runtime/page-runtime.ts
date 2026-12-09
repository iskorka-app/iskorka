import type { LoopGuard } from '@iskorka/engine-protocol';

import type { ProbeSite } from '../instrument/instrument.ts';
import { LOOP_GUARD_SLOTS, createLoopGuard } from './loop-guard.ts';
import { createProbeRuntime } from './probes.ts';
import { ValueRegistry, expandValue, serializeValue, setErrorTextRestorer } from './serialize.ts';
import type { NodeModuleImport } from './node-imports.ts';
import { restoreTabText } from './tab-text.ts';
import type { ExpandValueMessage, WorkerMessage } from './worker-messages.ts';

// The Browser environment's side of a run: what run-worker.ts
// is for Node, without anything of Node or of the DOM, so the same core runs
// in the tab's page and, in the engine's tests, in a worker thread. The engine
// host instruments the code; the page executes it as a module, records probes
// and console calls, and answers `expand`. One document serves one run.

/** Where the instrumented tab code finds the probe runtime and the loop guard (as in run-worker.ts). */
export const PROBE_RUNTIME_GLOBAL = '__iskorkaProbes';
export const LOOP_GUARD_GLOBAL = '__iskorkaLoopGuard';

/** Host → page: the run, then expansions of its values. */
export type PageInbound =
  | {
      type: 'start';
      code: string;
      probes: ProbeSite[];
      loopGuard?: LoopGuard;
      /** Bare specifiers of the run's packages → URLs of their bundles (packages/browser-deps.ts). */
      importMap?: Record<string, string>;
      /** Browser + Node: what the page needs from Node for this run. */
      node?: NodeSetup;
    }
  | ExpandValueMessage;

/** Browser + Node: modules to load with `require`, and the run's working folder and environment variables. */
export interface NodeSetup {
  modules: NodeModuleImport[];
  workingDirectory: string;
  environment?: Record<string, string>;
}

/**
 * An error as the page saw it. Chromium does not source-map `Error.stack`, so
 * the host places it on a tab line with the run's source map.
 */
export interface PageError {
  name: string;
  message: string;
  stack?: string;
  /** URL the run's module was loaded from; its frames in `stack` are the tab code's. */
  moduleUrl: string;
  /** Set for the loop guard's error: the loop's own line. */
  loopLine?: number;
  /** A thrown value that is not an Error. */
  nonError?: boolean;
}

/**
 * Page → host, in the order a run worker sends them (worker-messages.ts):
 * `records`, then `evaluated` or `failed` once the module body settles, then
 * `idle`. The page lives on after `idle`: its timers and events keep sending
 * `records` and `failed` until the next run replaces the document.
 */
export type PageOutbound = Exclude<WorkerMessage, { type: 'instrumented' } | { type: 'failed' }> | { type: 'failed'; error: PageError };

export interface PagePort {
  postMessage: (message: PageOutbound) => void;
  onMessage: (listener: (message: PageInbound) => void) => void;
}

export interface PageRuntimeOptions {
  /** A URL the run's module code loads from: blob: in a page, data: in a worker thread. */
  moduleUrl: (code: string) => string;
  /**
   * Starts a watchdog on another thread that raises the loop guard's flag in
   * `buffer` when the page stops yielding for `timeMs` (loop-watchdog.ts).
   * The code runs once this settles: a page's worker cannot start while the
   * page's own thread is stuck in a loop.
   */
  watchLoops: (timeMs: number, buffer: SharedArrayBuffer) => Promise<void> | void;
  /** Errors thrown outside the module body: in timers, event handlers, unhandled rejections. */
  onUncaughtError: (listener: (error: unknown) => void) => void;
  /** Makes the run's bare imports load these URLs (an import map in a page). */
  mapImports: (imports: Record<string, string>) => void;
  /**
   * Browser + Node only: prepares Node for the run (working folder, variables)
   * and loads its Node modules, returning the import map to them.
   */
  useNode?: (setup: NodeSetup) => Record<string, string>;
}

function pageError(error: unknown, moduleUrl: string): PageError {
  if (!(error instanceof Error)) return { name: 'NonError', message: String(error), moduleUrl, nonError: true };
  const loopLine = error.name === 'LoopGuardError' ? (error as { loopLine?: unknown }).loopLine : undefined;
  return {
    name: error.name,
    message: error.message,
    moduleUrl,
    ...(error.stack === undefined ? {} : { stack: error.stack }),
    ...(typeof loopLine === 'number' ? { loopLine } : {}),
  };
}

export function startPageRuntime(port: PagePort, options: PageRuntimeOptions): void {
  const registry = new ValueRegistry();
  let started = false;

  const run = async (code: string, probes: ProbeSite[], loopGuard: LoopGuard | undefined, importMap: Record<string, string> | undefined, node: NodeSetup | undefined): Promise<void> => {
    const runtime = createProbeRuntime(
      (records, dropped) =>
        port.postMessage({ type: 'records', records, ...(dropped ? { dropped: [...dropped].map(([probeId, count]) => ({ probeId, count })) } : {}) }),
      registry,
    );
    globalThis.__iskorkaProbes = runtime;
    if (loopGuard) {
      // Without a time limit, or without SharedArrayBuffer, nothing raises the flag.
      const buffer = typeof SharedArrayBuffer === 'function' ? new SharedArrayBuffer(LOOP_GUARD_SLOTS * Int32Array.BYTES_PER_ELEMENT) : undefined;
      if (buffer && loopGuard.timeMs !== undefined) await options.watchLoops(loopGuard.timeMs, buffer);
      globalThis.__iskorkaLoopGuard = createLoopGuard(loopGuard, buffer ? new Int32Array(buffer) : new Int32Array(LOOP_GUARD_SLOTS));
    }
    setErrorTextRestorer((message) => restoreTabText(message, undefined, probes));
    runtime.captureLibraryConsole();
    const moduleUrl = options.moduleUrl(code);
    options.onUncaughtError((error) => {
      runtime.flush();
      port.postMessage({ type: 'failed', error: pageError(error, moduleUrl) });
    });
    try {
      // Node modules load before the run's module, so a package that fails to load fails the run.
      if (node && !options.useNode) throw new Error('this page has no Node');
      const nodeImports = node && options.useNode ? options.useNode(node) : {};
      if (importMap || node) options.mapImports({ ...importMap, ...nodeImports });
      const namespace = (await import(/* @vite-ignore */ moduleUrl)) as { result?: unknown };
      runtime.flush();
      port.postMessage({ type: 'evaluated', result: serializeValue(namespace.result) });
    } catch (error) {
      runtime.flush();
      port.postMessage({ type: 'failed', error: pageError(error, moduleUrl) });
    }
    // The page keeps its values (and its events) until the next run replaces the document.
    port.postMessage({ type: 'idle', keepsValues: true });
  };

  port.onMessage((message) => {
    if (message.type === 'start') {
      if (started) throw new Error('a page serves one run; the host must load a fresh one');
      started = true;
      void run(message.code, message.probes, message.loopGuard, message.importMap, message.node);
      return;
    }
    const expansion = expandValue(registry, message.handle, message.offset, message.limit);
    port.postMessage({ type: 'expanded', id: message.id, ...(expansion ? { expansion } : {}) });
  });
}
