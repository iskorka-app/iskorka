import type { RunRequest } from '@iskorka/engine-js/worker-messages';

// What the executor hands a Gleam run worker: the compiled
// module and the facts its probes need, all plain data for postMessage.

export interface GleamRunPlan {
  /** The compiled module's JavaScript, `echo` routed to the run (executor.ts). */
  code: string;
  /** The vendored JavaScript of the stdlib: the module is served as if it lay there, so `./gleam/list.mjs` resolves. */
  libraryDirectory: string;
  /** The JavaScript the native gleam built for the installed packages (build/dev/javascript), when any are. */
  packagesDirectory?: string;
  /** Probes on top-level statements: once one starts, output belongs to its output probe (a console probe on its line). */
  statements: Array<{ probeId: number; outputProbeId: number; line: number }>;
  /** Probes whose value is shown; markers only say a statement started. */
  shownProbes: number[];
  /** The console probe of each `echo`, by the module line the compiler gives it. */
  echoes: Array<{ moduleLine: number; probeId: number }>;
  /** The tab line of each module line (index: module line − 1); null on the wrapper's own lines. */
  sourceLines: Array<number | null>;
}

export interface GleamRunRequest extends RunRequest {
  gleam: GleamRunPlan;
}

export const isGleamRunRequest = (request: RunRequest): request is GleamRunRequest => 'gleam' in request;

/** The name the compiler gives the module of every tab (compiler.ts): its errors say module `main`. */
export const TAB_MODULE = 'main';
