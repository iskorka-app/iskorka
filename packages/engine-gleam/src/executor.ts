import type { ProbeSite } from '@iskorka/engine-js/instrument';
import { createWorkerExecutor } from '@iskorka/engine-js/run-executor';
import type { RunExecution, RunExecutor } from '@iskorka/engine-js/run-executor';
import type { Diagnostic } from '@iskorka/engine-protocol';
import type { RunRequest, SerializedError, WorkerMessage } from '@iskorka/engine-js/worker-messages';

import type { CompileResult } from './compiler.ts';
import { moduleSourceLines, prepareRun } from './prepare.ts';
import type { GleamRunPlan, GleamRunRequest } from './run-plan.ts';
import type { WrappedScript } from './script-mode.ts';
import type { ScriptParser } from './script-parser.ts';
import type { VendorLayout } from './vendor.ts';

// Runs of a Gleam tab on the JavaScript target, behind the
// JS engine host: each run parses and wraps the tab (script-mode.ts), has the
// app's one compiler compile it, then runs the module in a fresh worker
// (run-worker.ts) that reports as a JS run worker does. Stop terminates the
// worker, as for a Node tab.

export const GLEAM_JS_ENVIRONMENT = 'gleam-js';

/** Output probes: one per top-level statement, beside its value probe, so output never reads as a value. */
const OUTPUT_PROBE_BASE = 1_000_000;
/** echo probes: one per line with an echo. */
const ECHO_PROBE_BASE = 2_000_000;
/** `echo(value, message, "src/main.gleam", LINE)`, as the compiler writes each call. */
const ECHO_CALL_LINE = /"src\/main\.gleam", (\d+)\)/g;
/** The compiler's own echo: kept under another name, ours takes the calls. */
const ECHO_DEFINITION = /^function echo\(value, message, file, line\) \{/m;
const ECHO_ROUTE = '\nfunction echo(value, message, file, line) {\n  return globalThis.__iskorkaGleam.echo(value, message, line);\n}\n';

export interface GleamExecutorOptions {
  /** The Gleam run worker's entry (run-worker.ts, a bundled file in the app). */
  runWorkerUrl: URL;
  parser: ScriptParser;
  /** The app's compiler; null when a newer request of this tab replaced the request. */
  compile: (module: string) => Promise<CompileResult | null>;
  vendor: VendorLayout;
  /** The installed packages' JavaScript, as the native gleam built it (build/dev/javascript). */
  packagesDirectory?: string;
}

const lineStart = (line: number): ProbeSite['start'] => ({ line, column: 0 });

function probeSites(wrapped: WrappedScript, echoLines: Array<{ probeId: number; line: number }>): ProbeSite[] {
  const sites: ProbeSite[] = [];
  for (const probe of wrapped.probes) {
    if (probe.kind !== 'marker') sites.push({ id: probe.id, kind: probe.kind, line: probe.line, start: lineStart(probe.line), end: lineStart(probe.line) });
    if (probe.topLevel) sites.push({ id: OUTPUT_PROBE_BASE + probe.id, kind: 'console', line: probe.line, start: lineStart(probe.line), end: lineStart(probe.line) });
  }
  for (const { probeId, line } of echoLines) sites.push({ id: probeId, kind: 'console', line, start: lineStart(line), end: lineStart(line) });
  return sites;
}

function runPlan(wrapped: WrappedScript, code: string, vendor: VendorLayout, packagesDirectory: string | undefined): { plan: GleamRunPlan; sites: ProbeSite[] } {
  const sourceLines = moduleSourceLines(wrapped);
  const echoModuleLines = [...new Set([...code.matchAll(ECHO_CALL_LINE)].map((match) => Number(match[1])))];
  const echoes = echoModuleLines.map((moduleLine, index) => ({ moduleLine, probeId: ECHO_PROBE_BASE + index + 1 }));
  const echoLines = echoes.flatMap(({ moduleLine, probeId }) => {
    const line = sourceLines[moduleLine - 1];
    return line ? [{ probeId, line }] : [];
  });
  const plan: GleamRunPlan = {
    code: code.replace(ECHO_DEFINITION, 'function echo$gleam(value, message, file, line) {') + (ECHO_DEFINITION.test(code) ? ECHO_ROUTE : ''),
    libraryDirectory: vendor.stdlibJavaScript,
    ...(packagesDirectory === undefined ? {} : { packagesDirectory }),
    statements: wrapped.probes.filter((probe) => probe.topLevel).map((probe) => ({ probeId: probe.id, outputProbeId: OUTPUT_PROBE_BASE + probe.id, line: probe.line })),
    shownProbes: wrapped.probes.filter((probe) => probe.kind !== 'marker').map((probe) => probe.id),
    echoes,
    sourceLines,
  };
  return { plan, sites: probeSites(wrapped, echoLines) };
}

export function createGleamExecutor(options: GleamExecutorOptions): RunExecutor {
  const workers = createWorkerExecutor(options.runWorkerUrl);
  return {
    environments: [GLEAM_JS_ENVIRONMENT],
    start(request: RunRequest): RunExecution {
      const messageListeners: Array<(message: WorkerMessage) => void> = [];
      const crashListeners: Array<(error: unknown) => void> = [];
      const exitListeners: Array<() => void> = [];
      let execution: RunExecution | undefined;
      let terminated = false;
      let released = false;
      const emit = (message: WorkerMessage): void => {
        for (const listener of messageListeners) listener(message);
      };
      const fail = (error: SerializedError, diagnostics: Diagnostic[] = []): void => {
        emit({ type: 'instrumented', probes: [], diagnostics });
        emit({ type: 'failed', error });
        emit({ type: 'idle', keepsValues: false });
      };

      const prepare = async (): Promise<void> => {
        // The host listens once start returns.
        await Promise.resolve();
        const prepared = await prepareRun(request.source, {
          parser: options.parser,
          compile: (module) => options.compile(module),
          target: 'javascript',
          ...(request.logpoints ? { logpoints: request.logpoints } : {}),
        });
        // Stopped or replaced while it compiled: the host has moved on.
        if (terminated || prepared === null) return;
        if (!prepared.ok) return fail(prepared.error, prepared.diagnostics);
        const { plan, sites } = runPlan(prepared.wrapped, prepared.code, options.vendor, options.packagesDirectory);
        emit({ type: 'instrumented', probes: sites, diagnostics: prepared.diagnostics });
        const gleamRequest: GleamRunRequest = { ...request, gleam: plan };
        execution = workers.start(gleamRequest);
        execution.onMessage(emit);
        execution.onCrash((error) => {
          for (const listener of crashListeners) listener(error);
        });
        execution.onExit(() => {
          for (const listener of exitListeners) listener();
        });
        if (released) execution.release();
      };
      prepare().catch((error: unknown) => fail({ kind: 'runtime', name: 'Error', message: `The Gleam run could not start: ${error instanceof Error ? error.message : String(error)}` }));

      return {
        onMessage: (listener) => messageListeners.push(listener),
        onCrash: (listener) => crashListeners.push(listener),
        onExit: (listener) => exitListeners.push(listener),
        expand: (message) => execution?.expand(message),
        release: () => {
          released = true;
          execution?.release();
        },
        terminate: () => {
          terminated = true;
          if (execution) execution.terminate();
          // Stopped before a worker ran it: nothing is left of the run.
          else for (const listener of exitListeners) listener();
        },
      };
    },
  };
}
