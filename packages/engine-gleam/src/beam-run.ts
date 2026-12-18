import type { EntrySource } from '@iskorka/engine-protocol';

import { moduleSourceLines } from './prepare.ts';
import type { PreparedRun } from './prepare.ts';
import type { BeamPackages } from './beam-packages.ts';
import { mergeLabels, withTabLabels } from './record-labels.ts';
import type { LabelTable } from './record-labels.ts';
import { PROBE_ERLANG_MODULE } from './script-mode.ts';

// A Gleam tab on the BEAM: what the runner's `gleam/run` takes (engines/beam,
// BeamRunner.Gleam; docs/protocol, "BEAM runner methods outside the protocol") — the
// compiled module's Erlang, its `echo` routed to the runner's probe module,
// and the plan of its probes.

export const GLEAM_BEAM_ENVIRONMENT = 'gleam-beam';
export const GLEAM_RUN_METHOD = 'gleam/run';

export interface BeamRunPlan {
  /** Probes on top-level statements: output after one starts belongs to its line. */
  statements: Array<{ probeId: number; line: number }>;
  /** Probes whose value is an entry; markers only say a statement started. */
  shown: Array<{ probeId: number; line: number; source: Exclude<EntrySource, 'console'> }>;
  /** The tab line of each module line with an `echo`. */
  echoes: Array<{ moduleLine: number; line: number }>;
  /** The tab line of each module line (index: module line − 1); null on the wrapper's own lines. */
  sourceLines: Array<number | null>;
  /** Record labels by `tag/size`: the vendored packages', the installed ones' and the tab's types. */
  labels: LabelTable;
  /** The installed packages' ebin folders, for the end of the VM's code path. */
  codePaths: string[];
}

export interface GleamRunParams {
  runId: string;
  /** The Erlang of module `main`. */
  module: string;
  plan: BeamRunPlan;
}

/**
 * `echo(Value, Message, ~"src/main.gleam", LINE)`, as the compiler writes each
 * call; the sigil keeps `-file("src/main.gleam", N).` out.
 */
const ECHO_CALL_LINE = /~"src\/main\.gleam", (\d+)\)/g;
/** The compiler's own echo, which writes to standard_error: kept under another name, ours takes the calls. */
const ECHO_DEFINITION = /^echo\(Value, Message, Filepath, Line\) ->/m;
const ECHO_ROUTE = `\necho(Value, Message, _Filepath, Line) ->\n    ${PROBE_ERLANG_MODULE}:echo(Value, Message, Line).\n`;

/** The module the runner compiles and the plan of its probes, from a tab wrapped and compiled for Erlang. */
export function beamRun(
  { wrapped, code, items }: Extract<PreparedRun, { ok: true }>,
  vendorLabels: LabelTable,
  packages: Pick<BeamPackages, 'codePaths' | 'labels'> = { codePaths: [], labels: {} },
): { module: string; plan: BeamRunPlan } {
  const sourceLines = moduleSourceLines(wrapped);
  const echoModuleLines = [...new Set([...code.matchAll(ECHO_CALL_LINE)].map((match) => Number(match[1])))];
  const routesEcho = ECHO_DEFINITION.test(code);
  return {
    module: routesEcho ? code.replace(ECHO_DEFINITION, 'echo@gleam(Value, Message, Filepath, Line) ->') + ECHO_ROUTE : code,
    plan: {
      statements: wrapped.probes.filter((probe) => probe.topLevel).map((probe) => ({ probeId: probe.id, line: probe.line })),
      shown: wrapped.probes.flatMap((probe) => (probe.kind === 'marker' ? [] : [{ probeId: probe.id, line: probe.line, source: probe.kind }])),
      echoes: echoModuleLines.flatMap((moduleLine) => {
        const line = sourceLines[moduleLine - 1];
        return line ? [{ moduleLine, line }] : [];
      }),
      sourceLines,
      labels: withTabLabels(mergeLabels(vendorLabels, packages.labels), items),
      codePaths: packages.codePaths,
    },
  };
}
