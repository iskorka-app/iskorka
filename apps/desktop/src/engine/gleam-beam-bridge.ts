import type { BeamPackages } from '@iskorka/engine-gleam/beam-packages';
import { GLEAM_BEAM_ENVIRONMENT, GLEAM_RUN_METHOD, beamRun } from '@iskorka/engine-gleam/beam-run';
import type { GleamRunParams } from '@iskorka/engine-gleam/beam-run';
import type { CompileResult, CompileTarget } from '@iskorka/engine-gleam/compiler';
import { prepareRun } from '@iskorka/engine-gleam/prepare';
import type { LabelTable } from '@iskorka/engine-gleam/record-labels';
import type { ScriptParser } from '@iskorka/engine-gleam/script-parser';
import { Methods } from '@iskorka/engine-protocol';
import type {
  CancelParams,
  InitializeResult,
  JsonRpcMessage,
  JsonRpcRequest,
  JsonRpcResponse,
  RunDiagnosticsParams,
  RunErrorParams,
  RunParams,
  RunResult,
  RunStatus,
  Transport,
} from '@iskorka/engine-protocol';

import { startBeamBridge } from './beam-bridge.ts';
import type { BeamBridge, BeamBridgeOptions } from './beam-bridge.ts';

// The engine host of a Gleam tab on the BEAM: an Elixir tab's BEAM bridge
// with the tab's compile in front of it. A `run` is parsed, wrapped and
// compiled for Erlang here (the app's one compiler), then goes to the runner
// as `gleam/run` with the module and the plan of its probes; everything else
// passes as it is. What the tab sees differently from an Elixir tab:
//
// - `initialize` answers for Gleam: engine `gleam`, `//?`, `gleam-beam`.
// - The compiler's diagnostics are the run's. They go out once the module
//   compiles, before it runs, as a JS tab's do; the runner's own
//   `run/diagnostics` (always empty for a Gleam run) would wipe them, so it
//   is not passed on.
// - A run that does not compile never reaches the runner: its error,
//   diagnostics and answer come from here. The previous run's processes then
//   live on until a run that compiles supersedes them.
// - Stop or a newer run while a run compiles answers it here, `stopped` or
//   `superseded`; a run is never sent to the runner after a newer one.
// - The installed Hex packages go with each run: their ebin folders for the
//   VM's code path, their records' labels. Another set than the VM ran with
//   gets a fresh VM, as modules it loaded stay loaded.

export interface GleamBeamBridgeOptions extends BeamBridgeOptions {
  parser: ScriptParser;
  /** The app's compiler; null when a newer request of this tab replaced the request. */
  compile: (module: string, target: CompileTarget) => Promise<CompileResult | null>;
  /** The vendored packages' record labels, for values. */
  labels: LabelTable;
  /** The installed Hex packages as they are now; none when not given. */
  packages?: () => BeamPackages;
}

const GLEAM_CAPABILITIES: InitializeResult['capabilities'] = {
  languages: ['gleam'],
  environments: [GLEAM_BEAM_ENVIRONMENT],
  magicComments: { line: '//?' },
  logpoints: true,
  loopGuard: false,
  lazyValues: true,
  cancel: 'terminate',
};

/** Two ends of an in-process channel; a message arrives after the current task, as over a port. */
function linkedTransports(): [Transport, Transport] {
  const handlers: [Array<(message: JsonRpcMessage) => void>, Array<(message: JsonRpcMessage) => void>] = [[], []];
  const end = (own: 0 | 1): Transport => ({
    send: (message) =>
      queueMicrotask(() => {
        for (const handler of handlers[own === 0 ? 1 : 0]) handler(message);
      }),
    onMessage: (handler) => handlers[own].push(handler),
    close: () => undefined,
  });
  return [end(0), end(1)];
}

const isRequest = (message: JsonRpcMessage): message is JsonRpcRequest => 'method' in message && 'id' in message;
const isResponse = (message: JsonRpcMessage): message is JsonRpcResponse => 'id' in message && !('method' in message);

interface Compiling {
  /** The tab's `run` request. */
  id: number;
  started: number;
}

export function startGleamBeamBridge({ client, parser, compile, labels, packages, ...bridgeOptions }: GleamBeamBridgeOptions): BeamBridge {
  const [toRunner, bridgeClient] = linkedTransports();
  /** The tab's `initialize` requests, whose answers are rewritten for Gleam. */
  const initializing = new Set<number>();
  /** The run being compiled: at most one, the newest. */
  let compiling: Compiling | null = null;
  /** The key of the set of packages the VM has run with; undefined before the first run. */
  let vmPackages: string | undefined;

  const answer = ({ id, started }: Compiling, status: RunStatus): void => {
    const result: RunResult = { status, durationMs: Math.round(performance.now() - started) };
    client.send({ jsonrpc: '2.0', id, result });
  };

  const notify = (method: string, params: RunErrorParams | RunDiagnosticsParams): void => client.send({ jsonrpc: '2.0', method, params });

  const startRun = async (request: JsonRpcRequest): Promise<void> => {
    const { runId, code, logpoints } = request.params as RunParams;
    if (compiling) answer(compiling, 'superseded');
    const run: Compiling = { id: request.id, started: performance.now() };
    compiling = run;
    const prepared = await prepareRun(code, { parser, compile, target: 'erlang', ...(logpoints ? { logpoints } : {}) }).catch((error: unknown) => ({
      ok: false as const,
      error: { kind: 'runtime' as const, name: 'Error', message: `The Gleam run could not start: ${error instanceof Error ? error.message : String(error)}` },
      diagnostics: [],
    }));
    // Stopped or replaced while it compiled: answered already.
    if (compiling !== run) return;
    compiling = null;
    if (prepared === null) return answer(run, 'superseded');
    notify(Methods.runDiagnostics, { runId, diagnostics: prepared.diagnostics });
    if (!prepared.ok) {
      notify(Methods.runError, { runId, error: prepared.error });
      return answer(run, 'failed');
    }
    const installed = packages?.() ?? { key: '', codePaths: [], labels: {} };
    if (vmPackages !== undefined && installed.key !== vmPackages) bridge.renew();
    vmPackages = installed.key;
    const { module, plan } = beamRun(prepared, labels, installed);
    const params: GleamRunParams = { runId, module, plan };
    toRunner.send({ jsonrpc: '2.0', id: request.id, method: GLEAM_RUN_METHOD, params });
  };

  client.onMessage((message) => {
    if (isRequest(message) && message.method === Methods.run) {
      void startRun(message);
      return;
    }
    if (!isRequest(message) && 'method' in message && message.method === Methods.cancelRequest && compiling?.id === (message.params as CancelParams).id) {
      answer(compiling, 'stopped');
      compiling = null;
      return;
    }
    if (isRequest(message) && message.method === Methods.initialize) initializing.add(message.id);
    toRunner.send(message);
  });

  toRunner.onMessage((message) => {
    if ('method' in message && message.method === Methods.runDiagnostics) return;
    if (isResponse(message) && initializing.delete(message.id) && message.result) {
      const { protocolVersion, engine } = message.result as InitializeResult;
      const result: InitializeResult = { protocolVersion, engine: { id: 'gleam', version: engine.version }, capabilities: GLEAM_CAPABILITIES };
      client.send({ jsonrpc: '2.0', id: message.id, result });
      return;
    }
    client.send(message);
  });

  const bridge = startBeamBridge({ ...bridgeOptions, client: bridgeClient });
  return bridge;
}
