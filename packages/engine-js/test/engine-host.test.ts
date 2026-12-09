import { performance } from 'node:perf_hooks';
import { MessageChannel } from 'node:worker_threads';
import { afterEach, describe, expect, it } from 'vitest';

import { ErrorCodes, Methods, PROTOCOL_VERSION, createConnection, nodePortTransport } from '@iskorka/engine-protocol';
import type {
  Connection,
  Entry,
  InitializeResult,
  RunDiagnosticsParams,
  RunEntriesParams,
  RunErrorParams,
  RunResult,
  ValueExpansion,
} from '@iskorka/engine-protocol';

import { startEngineHost } from '../src/host/engine-host.ts';
import { createWorkerExecutor } from '../src/host/run-executor.ts';
import type { RunExecutor } from '../src/host/run-executor.ts';
import { createTabFixture } from './helpers/tab-fixture.ts';
import type { TabFixture } from './helpers/tab-fixture.ts';

const RUN_WORKER_URL = new URL('../src/runtime/run-worker.ts', import.meta.url);

interface Session {
  client: Connection;
  entries: Map<string, Entry[]>;
  errors: Map<string, RunErrorParams['error'][]>;
  diagnostics: Map<string, RunDiagnosticsParams['diagnostics']>;
  run: (runId: string, code: string) => { id: number; result: Promise<RunResult> };
}

let fixture: TabFixture | undefined;
let connections: Connection[] = [];

afterEach(() => {
  for (const connection of connections) connection.dispose();
  connections = [];
  fixture?.cleanup();
  fixture = undefined;
});

// The contract seen by any client: drives the JS engine over the protocol
// from plain Node, without Electron. `wrap` stands between the host and its
// run workers, to change the order in which their events arrive.
function openSession(environment?: () => Readonly<Record<string, string>>, wrap?: (executor: RunExecutor) => RunExecutor): Session {
  fixture = createTabFixture('none');
  const { port1, port2 } = new MessageChannel();
  const host = startEngineHost(nodePortTransport(port1), {
    ...(wrap ? { executor: wrap(createWorkerExecutor(RUN_WORKER_URL)) } : { runWorkerUrl: RUN_WORKER_URL }),
    workingDirectory: fixture.workingDirectory,
    packageStoreDirectory: fixture.packageStoreDirectory,
    ...(environment ? { environment } : {}),
  });
  const client = createConnection(nodePortTransport(port2));
  connections.push(client, host);

  const entries = new Map<string, Entry[]>();
  const errors = new Map<string, RunErrorParams['error'][]>();
  const diagnostics = new Map<string, RunDiagnosticsParams['diagnostics']>();
  client.onNotification(Methods.runEntries, (params: RunEntriesParams) => {
    entries.set(params.runId, [...(entries.get(params.runId) ?? []), ...params.entries]);
  });
  client.onNotification(Methods.runError, (params: RunErrorParams) => {
    errors.set(params.runId, [...(errors.get(params.runId) ?? []), params.error]);
  });
  client.onNotification(Methods.runDiagnostics, (params: RunDiagnosticsParams) => diagnostics.set(params.runId, params.diagnostics));

  return {
    client,
    entries,
    errors,
    diagnostics,
    run: (runId, code) => client.sendRequest<RunResult>(Methods.run, { runId, code }),
  };
}

describe('engine protocol contract (JS engine)', () => {
  it('should describe the engine on initialize', async () => {
    const { client } = openSession();
    const result = await client.sendRequest<InitializeResult>(Methods.initialize, { protocolVersion: PROTOCOL_VERSION }).result;
    expect(result).toMatchObject({
      protocolVersion: '0.4',
      engine: { id: 'js' },
      capabilities: { languages: ['typescript', 'javascript'], environments: ['node'], loopGuard: true },
    });
  });

  it('should stream entries with lines and complete the run', async () => {
    const session = openSession();
    const result = await session.run('r1', '1 + 2').result;
    expect(result.status).toBe('completed');
    expect(session.entries.get('r1')).toEqual([{ line: 1, source: 'auto-log', value: { kind: 'number', value: '3' } }]);
  });

  it('should send console entries with their level, and library output without a line', async () => {
    const session = openSession();
    await session.run('r1', "console.warn('careful', 1)\nimport noisy from 'noisy-pkg'\nnoisy()").result;
    expect(session.entries.get('r1')).toEqual([
      { line: 1, source: 'console', level: 'warn', args: [{ kind: 'string', value: 'careful' }, { kind: 'number', value: '1' }] },
      { line: null, source: 'console', level: 'warn', args: [{ kind: 'string', value: 'from library' }] },
      { line: 3, source: 'auto-log', value: { kind: 'number', value: '1' } },
    ]);
  });

  it('should end a run only after its timers have fired', async () => {
    const session = openSession();
    const result = await session.run('r1', "const timer = setTimeout(() => { 'late' //?\n}, 50)").result;
    expect(result.status).toBe('completed');
    expect(result.durationMs).toBeGreaterThanOrEqual(50);
    expect(session.entries.get('r1')).toEqual([{ line: 1, source: 'magic-comment', value: { kind: 'string', value: 'late' } }]);
  });

  it('should supersede a running run with the next one and drop its later entries', async () => {
    const session = openSession();
    const first = session.run('r1', 'const ticker = setInterval(() => { Date.now() //?\n}, 5)');
    await new Promise((resolve) => setTimeout(resolve, 100));
    const second = session.run('r2', '2 + 2');
    await expect(first.result).resolves.toMatchObject({ status: 'superseded' });
    const entriesAtSupersede = session.entries.get('r1')?.length ?? 0;
    await expect(second.result).resolves.toMatchObject({ status: 'completed' });
    expect(session.entries.get('r2')).toEqual([{ line: 1, source: 'auto-log', value: { kind: 'number', value: '4' } }]);
    expect(session.entries.get('r1')?.length ?? 0).toBe(entriesAtSupersede);
  });

  it('should report dropped entries per line as running totals', async () => {
    const session = openSession();
    const dropped: RunEntriesParams['dropped'][] = [];
    session.client.onNotification(Methods.runEntries, (params: RunEntriesParams) => {
      session.entries.set(params.runId, [...(session.entries.get(params.runId) ?? []), ...params.entries]);
      if (params.dropped) dropped.push(params.dropped);
    });
    await session.run('r1', 'for (let i = 0; i < 1500; i++) console.log(i)').result;
    expect(session.entries.get('r1')).toHaveLength(1000);
    expect(dropped.at(-1)).toEqual([{ line: 1, count: 500 }]);
  });

  it('should stop an endless loop quickly and run the next code right after', async () => {
    const session = openSession();
    const run = session.run('r1', 'for (;;) {}');
    await new Promise((resolve) => setTimeout(resolve, 100));
    const cancelledAt = performance.now();
    session.client.sendNotification(Methods.cancelRequest, { id: run.id });
    await expect(run.result).resolves.toMatchObject({ status: 'stopped' });
    const stopMs = performance.now() - cancelledAt;
    const next = await session.run('r2', '1 + 1').result;
    const nextRunMs = performance.now() - cancelledAt - stopMs;
    console.info(`[stop] cancel → stopped ${stopMs.toFixed(1)} ms; next run ${nextRunMs.toFixed(1)} ms`);
    expect(next.status).toBe('completed');
    expect(session.entries.get('r2')).toEqual([{ line: 1, source: 'auto-log', value: { kind: 'number', value: '2' } }]);
    // Stop aims at 50 ms; this loose bound only catches regressions, even on a slow CI runner.
    expect(stopMs).toBeLessThan(500);
  });

  it('should stop an endless loop on cancel', async () => {
    const session = openSession();
    const run = session.run('r1', 'for (;;) {}');
    await new Promise((resolve) => setTimeout(resolve, 100));
    session.client.sendNotification(Methods.cancelRequest, { id: run.id });
    await expect(run.result).resolves.toMatchObject({ status: 'stopped' });
  });

  it('should stop an endless loop with the loop guard of the run request', async () => {
    const session = openSession();
    const request = session.client.sendRequest<RunResult>(Methods.run, { runId: 'r1', code: 'let n = 0\nwhile (true) n++', loopGuard: { timeMs: 200 } });
    await expect(request.result).resolves.toMatchObject({ status: 'failed' });
    expect(session.errors.get('r1')).toEqual([expect.objectContaining({ kind: 'runtime', name: 'LoopGuardError', line: 2 })]);
  });

  it('should page through an object of 10 000 keys with value/expand', async () => {
    const session = openSession();
    await session.run('r1', 'Object.fromEntries(Array.from({ length: 10000 }, (_, i) => [`k${i}`, i]))').result;
    const value = session.entries.get('r1')?.[0]?.value as { handle?: number; size: number };
    expect(value).toMatchObject({ kind: 'object', size: 10_000, handle: expect.any(Number) });
    const page = await session.client.sendRequest<ValueExpansion>(Methods.valueExpand, { runId: 'r1', handle: value.handle, offset: 100, limit: 100 }).result;
    expect(page).toMatchObject({ kind: 'children', total: 10_000 });
    expect(page.kind === 'children' ? [page.children[0]?.name, page.children.length] : []).toEqual(['k100', 100]);
  });

  it('should call a getter only when asked through value/expand', async () => {
    const session = openSession();
    await session.run('r1', 'let calls = 0;\n({ get answer() { calls++; return 42 } })').result;
    const value = session.entries.get('r1')?.[0]?.value as { properties: Array<{ value: { handle: number } }> };
    const getter = value.properties[0]?.value;
    expect(getter).toMatchObject({ kind: 'getter', handle: expect.any(Number) });
    await expect(session.client.sendRequest(Methods.valueExpand, { runId: 'r1', handle: getter?.handle }).result).resolves.toEqual({
      kind: 'value',
      value: { kind: 'number', value: '42' },
    });
  });

  it('should answer value/expand for a replaced run with an expired error', async () => {
    const session = openSession();
    await session.run('r1', '({ list: Array.from({ length: 200 }, (_, i) => i) })').result;
    const root = session.entries.get('r1')?.[0]?.value as { properties: Array<{ value: { handle: number } }> };
    const list = root.properties[0]?.value;
    await session.run('r2', '1 + 1').result;
    await expect(session.client.sendRequest(Methods.valueExpand, { runId: 'r1', handle: list?.handle }).result).rejects.toMatchObject({
      code: ErrorCodes.valueExpired,
    });
  });

  it('should give each run the environment variables the host has at that moment', async () => {
    let variables: Record<string, string> = { GREETING: 'hello' };
    const session = openSession(() => variables);
    await session.run('r1', 'process.env.GREETING').result;
    variables = { GREETING: 'bonjour' };
    await session.run('r2', '[process.env.GREETING, process.env.REMOVED]').result;
    expect(session.entries.get('r1')?.[0]?.value).toEqual({ kind: 'string', value: 'hello' });
    expect(session.entries.get('r2')?.[0]?.value).toMatchObject({ kind: 'array', items: [{ kind: 'string', value: 'bonjour' }, { kind: 'undefined' }] });
  });

  it('should report an uncaught error and fail the run', async () => {
    const session = openSession();
    const result = await session.run('r1', "throw new Error('boom')").result;
    expect(result.status).toBe('failed');
    expect(session.errors.get('r1')).toEqual([expect.objectContaining({ kind: 'runtime', name: 'Error', message: 'boom', line: 1 })]);
  });

  it('should report a syntax error with its position and run nothing', async () => {
    const session = openSession();
    const result = await session.run('r1', '1 + 1\nconst a =').result;
    expect(result.status).toBe('failed');
    expect(session.errors.get('r1')).toEqual([expect.objectContaining({ kind: 'syntax', line: 2 })]);
    expect(session.entries.get('r1')).toBeUndefined();
  });

  it('should send instrumentation diagnostics', async () => {
    const session = openSession();
    await session.run('r1', 'let x //?').result;
    expect(session.diagnostics.get('r1')).toEqual([{ line: 1, message: expect.any(String) }]);
  });
});

// The app shows the stack of an error (its inspector): what the tab code
// called and where, not the runner that loaded it, nor Node's internals.
describe('error stacks', () => {
  it('should send the frames of the tab code, by the file name only, without the runner below them', async () => {
    const session = openSession();
    await session.run('r1', "const fail = () => { throw new Error('boom') }\nfail()").result;
    expect(session.errors.get('r1')?.[0]?.stack).toMatch(/^Error: boom\n {4}at fail \(__entry__\.tsx:1:\d+\)\n {4}at .*\(?__entry__\.tsx:2:\d+\)?$/);
  });

  it('should leave out the timers below a timer callback that throws', async () => {
    const session = openSession();
    await session.run('r1', "setTimeout(() => { throw new Error('later') }, 0)").result;
    expect(session.errors.get('r1')?.[0]?.stack).toMatch(/^Error: later\n {4}at .*\(__entry__\.tsx:1:\d+\)$/);
  });

  it("should show a loop the loop guard stopped at its tab line, without the guard's own frame", async () => {
    const session = openSession();
    await session.client.sendRequest<RunResult>(Methods.run, { runId: 'r1', code: 'let n = 0\nwhile (true) n++', loopGuard: { timeMs: 200 } }).result;
    expect(session.errors.get('r1')?.[0]?.stack).toMatch(/^LoopGuardError: [^\n]*\n {4}at (?:.* \()?__entry__\.tsx:2:\d+\)?$/);
  });
});

// V8 names what it could not call, construct or iterate by printing that
// expression. A probe wrapped around it must not show up in the message: the
// text is the one Node gives for the same code without probes.
describe('error messages of probed code', () => {
  it.each([
    ['a console call whose result is called (no semicolon before a parenthesis)', "const items = [1]\nconsole.log('items', items.length)\n({ total: 1 })", 'console.log(...) is not a function'],
    ['a callee with a magic comment', 'const fn = 5\nfn /*?*/ ()', 'fn is not a function'],
    ['a member callee with a magic comment', 'const obj = { m: 1 }\nobj.m /*?*/ ()', 'obj.m is not a function'],
    ['an optional chain callee with a magic comment', 'const user = { profile: { name: 5 } }\nuser?.profile.name /*?*/ ()', 'user?.profile.name is not a function'],
    ['an iterable with a magic comment', 'const n = 5\nfor (const x of n /*?*/) {}', 'n is not iterable'],
    ['a spread with a magic comment', 'const n = 5\n;[...n /*?*/]', 'n is not iterable'],
    ['a constructor with a magic comment', 'const C = 5\nnew (C /*?*/)()', 'C is not a constructor'],
    ['a console call that is iterated', 'const x = 1\nfor (const item of console.log(x)) {}', 'console.log is not a function or its return value is not iterable'],
  ])('should name the code, not the probe, for %s', async (_case, code, message) => {
    const session = openSession();
    await session.run('r1', code).result;
    expect(session.errors.get('r1')).toEqual([expect.objectContaining({ name: 'TypeError', message, line: 2 })]);
  });

  it('should name the code in an error thrown later from a timer', async () => {
    const session = openSession();
    await session.run('r1', 'const fn = 5\nsetTimeout(() => fn /*?*/ (), 0)').result;
    expect(session.errors.get('r1')).toEqual([expect.objectContaining({ name: 'TypeError', message: 'fn is not a function', line: 2 })]);
  });

  // A worker's uncaught error and its messages arrive by different ways, and a
  // slow host can get the error before the message with the run's probes.
  it('should name the code in an error thrown from a timer even when the probes arrive after it', async () => {
    const lateMessages = (executor: RunExecutor): RunExecutor => ({
      ...executor,
      start(request) {
        const execution = executor.start(request);
        return { ...execution, onMessage: (listener) => execution.onMessage((message) => setTimeout(() => listener(message), 200)) };
      },
    });
    const session = openSession(undefined, lateMessages);
    await session.run('r1', 'const fn = 5\nsetTimeout(() => fn /*?*/ (), 0)').result;
    expect(session.errors.get('r1')).toEqual([expect.objectContaining({ name: 'TypeError', message: 'fn is not a function', line: 2 })]);
  });

  it('should name the code in a caught error shown as a value', async () => {
    const session = openSession();
    await session.run('r1', "const fn = 5\nlet caught\ntry { fn /*?*/ () } catch (error) { caught = error }\ncaught").result;
    expect(session.entries.get('r1')?.at(-1)).toEqual({ line: 4, source: 'auto-log', value: expect.objectContaining({ kind: 'error', message: 'fn is not a function' }) });
  });

  it('should leave an error message alone when it only looks like a probe', async () => {
    const session = openSession();
    await session.run('r1', "throw new TypeError('__crab12cd_probe(...) is not a function')").result;
    expect(session.errors.get('r1')).toEqual([expect.objectContaining({ message: '__crab12cd_probe(...) is not a function' })]);
  });
});
