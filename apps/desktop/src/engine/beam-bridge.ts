import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';

import { GLEAM_RUN_METHOD } from '@iskorka/engine-gleam/beam-run';
import { ErrorCodes, Methods, stdioTransport } from '@iskorka/engine-protocol';
import type { Entry, JsonRpcMessage, JsonRpcRequest, RunEntriesParams, RunErrorParams, RunResult, Transport } from '@iskorka/engine-protocol';

import type { RunnerLaunch } from '../shared/beam.ts';

// The engine host of an Elixir tab: the tab's messages go to the BEAM runner
// over its stdio and its answers come back, untouched. The bridge adds what a
// separate VM needs:
//
// - The runner's raw stdout and stderr (`:erlang.display`, a NIF's printf,
//   the VM's own complaints) become entries without a line of the current run.
// - A VM that dies takes its run with it: the run fails with the reason, and
//   the next message starts a fresh VM, which gets the tab's `initialize` again.
//   Exit code 3 is the runner asking for a fresh VM: its atom table is nearly
//   full, or a run was killed while installing packages. Exit code 4 asks for
//   the run that was going to be sent to a fresh VM (Mix.install with other
//   packages than the VM has). No failure is reported for either: a run
//   still going (one that waited for the install, the one asking) goes to the
//   fresh VM, and the tab sees one run. A run is sent again once.
// - New environment variables need a new VM (the runner reads them at
//   start): it is replaced as soon as no run is going.
// - Without Elixir there is no VM: `initialize` and `run` answer why.
//
// A Gleam tab on the BEAM sends the runner `gleam/run` instead of `run`
// (gleam-beam-bridge.ts): for all of the above it is a run too.

const RUNNER_ASKS_FOR_FRESH_VM = 3;
const RUNNER_ASKS_TO_RERUN_IN_FRESH_VM = 4;
/** The VM halts when its stdin closes; one that does not is killed after this. */
const CLOSE_GRACE_MS = 2000;
/** Raw output is sent in batches, as the runner sends its entries. */
const RAW_BATCH_MS = 16;
/** Three VMs that die this soon after starting mean something is broken: no fourth. */
const CRASH_LOOP_COUNT = 3;
const CRASH_LOOP_WINDOW_MS = 10_000;
/** Ids of the bridge's own requests to the runner (the replayed initialize); far from the tab's. */
const OWN_REQUEST_IDS_FROM = 1_000_000_000;
/** The last of the VM's stderr goes into the reason of a crash. */
const MAX_STDERR_IN_REASON = 2000;

export interface BeamBridgeOptions {
  client: Transport;
  /** How to start the runner; null when there is no usable Elixir, with `unavailable` saying why. */
  launch: RunnerLaunch | null;
  unavailable?: string;
  workingDirectory: string;
  environment: Readonly<Record<string, string>>;
}

export interface BeamBridge {
  setEnvironment: (variables: Readonly<Record<string, string>>) => void;
  /** A fresh VM for what comes next: at once, or once the run going has ended. */
  renew: () => void;
  /** Stops the VM; resolves once it has exited (on Windows its working folder is locked until then). */
  close: () => Promise<void>;
}

interface Runner {
  process: ChildProcess;
  transport: Transport;
  stderr: string;
  startedAt: number;
  closing: boolean;
}

const isRequest = (message: JsonRpcMessage): message is JsonRpcRequest => 'method' in message && 'id' in message;
const isRun = (request: JsonRpcRequest): boolean => request.method === Methods.run || request.method === GLEAM_RUN_METHOD;

export function startBeamBridge({ client, launch, unavailable, workingDirectory, environment: initialEnvironment }: BeamBridgeOptions): BeamBridge {
  let environment = initialEnvironment;
  let runner: Runner | null = null;
  /** The tab's `initialize` params, replayed to every fresh VM. */
  let initializeParams: unknown = null;
  let nextOwnId = OWN_REQUEST_IDS_FROM;
  /** The tab's requests the current VM has not answered: id → run id, or null for other methods. */
  const pending = new Map<number, string | null>();
  /** The run requests the current VM has not answered, to send again to a fresh VM. */
  const pendingRuns = new Map<number, JsonRpcRequest>();
  /** Ids of runs already sent again: a second ask fails them. */
  const sentAgain = new Set<number>();
  let currentRunId: string | null = null;
  let restartWhenIdle = false;
  const crashes: number[] = [];
  let closed = false;
  let rawBatch: Entry[] = [];
  let rawTimer: ReturnType<typeof setTimeout> | null = null;

  const sendToClient = (message: JsonRpcMessage): void => {
    if (!closed) client.send(message);
  };

  const flushRaw = (): void => {
    rawTimer = null;
    if (rawBatch.length === 0 || currentRunId === null) {
      rawBatch = [];
      return;
    }
    const params: RunEntriesParams = { runId: currentRunId, entries: rawBatch };
    rawBatch = [];
    sendToClient({ jsonrpc: '2.0', method: Methods.runEntries, params });
  };

  const rawOutput = (bytes: Uint8Array, level: 'log' | 'error'): void => {
    const text = new TextDecoder().decode(bytes).replace(/\r?\n$/, '');
    if (!text) return;
    rawBatch.push({ line: null, source: 'console', level, args: [{ kind: 'string', value: text }] });
    rawTimer ??= setTimeout(flushRaw, RAW_BATCH_MS);
  };

  /** Answers the tab's open requests of a VM that is gone. */
  const failPending = (reason: string): void => {
    for (const [id, runId] of pending) {
      if (runId !== null) {
        const error: RunErrorParams = { runId, error: { kind: 'runtime', name: 'RunnerExit', message: reason } };
        sendToClient({ jsonrpc: '2.0', method: Methods.runError, params: error });
        const result: RunResult = { status: 'failed', durationMs: 0 };
        sendToClient({ jsonrpc: '2.0', id, result });
      } else {
        sendToClient({ jsonrpc: '2.0', id, error: { code: ErrorCodes.valueExpired, message: reason } });
      }
    }
    pending.clear();
    pendingRuns.clear();
  };

  const stop = (target: Runner): void => {
    target.closing = true;
    target.process.stdin?.end();
    const timer = setTimeout(() => target.process.kill(), CLOSE_GRACE_MS);
    target.process.once('exit', () => clearTimeout(timer));
  };

  const start = (startLaunch: RunnerLaunch): Runner => {
    const stdio: Array<'pipe'> = startLaunch.protocolFd === 3 ? ['pipe', 'pipe', 'pipe', 'pipe'] : ['pipe', 'pipe', 'pipe'];
    const child = spawn(startLaunch.command, startLaunch.args, { cwd: workingDirectory, env: { ...process.env, ...startLaunch.environment, ...environment }, stdio, windowsHide: true });
    const channel = child.stdio[startLaunch.protocolFd];
    if (!child.stdin || !channel || !('on' in channel)) throw new Error('the runner has no protocol channel');
    // Writing to a VM that has just died fails with EPIPE; its exit, not the write, says what happened.
    child.stdin.on('error', () => undefined);
    const transport = stdioTransport({
      input: child.stdin,
      output: channel,
      headerLineBreak: startLaunch.protocolFd === 1 ? '\n' : '\r\n',
      // On fd 1 the channel carries the VM's raw stdout too: what is not a frame is output.
      onStray: (bytes) => rawOutput(bytes, 'log'),
    });
    const fresh: Runner = { process: child, transport, stderr: '', startedAt: Date.now(), closing: false };
    if (startLaunch.protocolFd !== 1) child.stdout?.on('data', (chunk: Uint8Array) => rawOutput(chunk, 'log'));
    child.stderr?.on('data', (chunk: Uint8Array) => {
      fresh.stderr = (fresh.stderr + new TextDecoder().decode(chunk)).slice(-MAX_STDERR_IN_REASON);
      rawOutput(chunk, 'error');
    });
    fresh.transport.onMessage((message) => {
      if (runner !== fresh) return;
      if ('id' in message && !('method' in message) && typeof message.id === 'number' && message.id >= OWN_REQUEST_IDS_FROM) return;
      if ('id' in message && !('method' in message)) {
        pending.delete(message.id);
        pendingRuns.delete(message.id);
        if (restartWhenIdle && ![...pending.values()].some((runId) => runId !== null)) replace();
      }
      flushRaw();
      sendToClient(message);
    });
    child.on('error', (error) => exited(fresh, null, error.message));
    child.on('exit', (code, signal) => exited(fresh, code, signal ? `signal ${signal}` : null));
    // A fresh VM has not seen the tab's initialize: it gets it again, and its answer stays here.
    if (initializeParams !== null) {
      fresh.transport.send({ jsonrpc: '2.0', id: nextOwnId, method: Methods.initialize, params: initializeParams });
      nextOwnId += 1;
    }
    return fresh;
  };

  const crashLooping = (): boolean => crashes.filter((at) => Date.now() - at < CRASH_LOOP_WINDOW_MS).length >= CRASH_LOOP_COUNT;

  /** A fresh VM right away, so the next run does not wait for one; none while VMs keep dying. */
  const startNext = (): void => {
    runner = launch && !closed && !crashLooping() ? start(launch) : null;
  };

  const exited = (gone: Runner, code: number | null, cause: string | null): void => {
    if (runner !== gone) return;
    runner = null;
    if (gone.closing || closed) return;
    flushRaw();
    const runGoing = [...pending.values()].some((runId) => runId !== null);
    if ((code === RUNNER_ASKS_FOR_FRESH_VM || code === RUNNER_ASKS_TO_RERUN_IN_FRESH_VM) && pendingRuns.size > 0) {
      if ([...pendingRuns.keys()].some((id) => sentAgain.has(id))) {
        failPending('The run asked for a fresh VM again in the fresh VM it was sent to');
        startNext();
        return;
      }
      sendAgainToFreshVm();
      return;
    }
    if (code === RUNNER_ASKS_FOR_FRESH_VM && !runGoing) {
      failPending('the runner restarted');
      startNext();
      return;
    }
    const stderr = gone.stderr.trim();
    failPending(`The BEAM VM stopped (${cause ?? `exit code ${String(code)}`})${stderr ? `: ${stderr}` : ''}`);
    if (Date.now() - gone.startedAt < CRASH_LOOP_WINDOW_MS) crashes.push(Date.now());
    startNext();
  };

  /** The going runs to a fresh VM, with their ids; other open requests were about the gone VM's values. */
  const sendAgainToFreshVm = (): void => {
    const runs = [...pendingRuns.values()].map((request) => ({ request, runId: pending.get(request.id) ?? null }));
    for (const { request } of runs) pending.delete(request.id);
    failPending('the runner restarted');
    startNext();
    const target = runner;
    if (!target) {
      for (const { request, runId } of runs) pending.set(request.id, runId);
      failPending('The BEAM VM keeps stopping as soon as it starts');
      return;
    }
    for (const { request, runId } of runs) {
      sentAgain.add(request.id);
      pending.set(request.id, runId);
      pendingRuns.set(request.id, request);
      target.transport.send(request);
    }
  };

  const replace = (): void => {
    restartWhenIdle = false;
    if (runner) stop(runner);
    startNext();
  };

  const runnerFor = (): Runner | string => {
    if (!launch) return unavailable ?? 'Elixir is not available';
    if (crashLooping()) return 'The BEAM VM keeps stopping as soon as it starts; see the output for what it printed';
    runner ??= start(launch);
    return runner;
  };

  client.onMessage((message) => {
    if (closed) return;
    if (isRequest(message) && message.method === Methods.initialize) initializeParams = message.params ?? {};
    const target = runnerFor();
    if (typeof target === 'string') {
      answerUnavailable(message, target);
      return;
    }
    if (isRequest(message)) {
      const runId = isRun(message) ? ((message.params as { runId?: unknown } | undefined)?.runId ?? null) : null;
      if (typeof runId === 'string') currentRunId = runId;
      pending.set(message.id, typeof runId === 'string' ? runId : null);
      if (isRun(message)) pendingRuns.set(message.id, message);
    }
    target.transport.send(message);
  });

  const answerUnavailable = (message: JsonRpcMessage, reason: string): void => {
    if (!isRequest(message)) return;
    if (isRun(message)) {
      const runId = (message.params as { runId?: unknown } | undefined)?.runId;
      if (typeof runId === 'string') sendToClient({ jsonrpc: '2.0', method: Methods.runError, params: { runId, error: { kind: 'runtime', name: 'ElixirUnavailable', message: reason } } });
      sendToClient({ jsonrpc: '2.0', id: message.id, result: { status: 'failed', durationMs: 0 } });
      return;
    }
    sendToClient({ jsonrpc: '2.0', id: message.id, error: { code: ErrorCodes.engineUnavailable, message: reason } });
  };

  const renew = (): void => {
    if (!runner) return;
    if ([...pending.values()].some((runId) => runId !== null)) restartWhenIdle = true;
    else replace();
  };

  // Started at once: the first run of the tab should not wait for a cold VM.
  startNext();

  return {
    setEnvironment: (variables) => {
      if (JSON.stringify(variables) === JSON.stringify(environment)) return;
      environment = variables;
      renew();
    },
    renew,
    close: () => {
      closed = true;
      if (rawTimer) clearTimeout(rawTimer);
      const closing = runner;
      runner = null;
      if (!closing || closing.process.exitCode !== null || closing.process.signalCode !== null) return Promise.resolve();
      const exited = new Promise<void>((resolve) => closing.process.once('exit', () => resolve()));
      stop(closing);
      return exited;
    },
  };
}
