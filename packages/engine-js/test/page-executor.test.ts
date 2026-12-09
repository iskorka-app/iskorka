import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { pathToFileURL } from 'node:url';
import { MessageChannel } from 'node:worker_threads';
import { afterEach, describe, expect, it } from 'vitest';

import { Methods, PROTOCOL_VERSION, createConnection, nodePortTransport } from '@iskorka/engine-protocol';
import type { Connection, Entry, InitializeResult, RunEntriesParams, RunErrorParams, RunParams, RunResult, ValueExpansion } from '@iskorka/engine-protocol';

import { startEngineHost } from '../src/host/engine-host.ts';
import { createPageExecutor } from '../src/host/page-executor.ts';
import type { PagePackages } from '../src/host/page-executor.ts';
import { createFakePage } from './helpers/fake-page.ts';
import type { FakePage } from './helpers/fake-page.ts';

interface Session {
  client: Connection;
  page: FakePage;
  entries: Map<string, Entry[]>;
  errors: Map<string, RunErrorParams['error'][]>;
  run: (runId: string, code: string, extra?: Partial<RunParams>) => { id: number; result: Promise<RunResult> };
}

let pages: FakePage[] = [];
let connections: Connection[] = [];
let packagesRoot: string | undefined;

afterEach(async () => {
  for (const connection of connections) connection.dispose();
  connections = [];
  await Promise.all(pages.map((page) => page.dispose()));
  pages = [];
  if (packagesRoot) rmSync(packagesRoot, { recursive: true, force: true });
  packagesRoot = undefined;
});

/** A package store with one CommonJS package, its bundles loaded from files like the page loads them from the runner scheme. */
function packageStore(): PagePackages {
  packagesRoot = mkdtempSync(path.join(os.tmpdir(), 'iskorka-page-packages-'));
  const packageFolder = path.join(packagesRoot, 'store', 'node_modules', 'greeter');
  mkdirSync(packageFolder, { recursive: true });
  writeFileSync(path.join(packageFolder, 'package.json'), JSON.stringify({ name: 'greeter', version: '1.0.0' }));
  writeFileSync(path.join(packageFolder, 'index.js'), 'exports.greet = (name) => `hi ${name}`;');
  const workingDirectory = path.join(packagesRoot, 'work');
  mkdirSync(workingDirectory);
  const cacheDirectory = path.join(packagesRoot, 'cache');
  // The runner scheme serves bundles as modules whatever lies above them; Node,
  // which loads them in this stand-in page, asks the nearest package.json, and a
  // typeless one in the home folder (the home PC runner has one) made it warn.
  mkdirSync(cacheDirectory);
  writeFileSync(path.join(cacheDirectory, 'package.json'), JSON.stringify({ type: 'module' }));
  return {
    workingDirectory,
    packageStoreDirectory: path.join(packagesRoot, 'store'),
    cacheDirectory,
    bundleUrl: (folder, file) => pathToFileURL(path.join(cacheDirectory, folder, file)).href,
  };
}

// The Browser environment's contract: the same protocol host,
// runs executed by the page runtime in a stand-in page (a worker thread).
function openSession(packages?: PagePackages, nodeAccess = false, environment?: () => Readonly<Record<string, string>>): Session {
  const page = createFakePage();
  const { port1, port2 } = new MessageChannel();
  const host = startEngineHost(nodePortTransport(port1), {
    workingDirectory: packages?.workingDirectory ?? '/',
    packageStoreDirectory: packages?.packageStoreDirectory ?? '/',
    executor: createPageExecutor(page, packages, { nodeAccess }),
    ...(environment ? { environment } : {}),
  });
  const client = createConnection(nodePortTransport(port2));
  connections.push(client, host);
  pages.push(page);
  const entries = new Map<string, Entry[]>();
  const errors = new Map<string, RunErrorParams['error'][]>();
  client.onNotification(Methods.runEntries, (params: RunEntriesParams) => entries.set(params.runId, [...(entries.get(params.runId) ?? []), ...params.entries]));
  client.onNotification(Methods.runError, (params: RunErrorParams) => errors.set(params.runId, [...(errors.get(params.runId) ?? []), params.error]));
  return {
    client,
    page,
    entries,
    errors,
    run: (runId, code, extra = {}) => client.sendRequest<RunResult>(Methods.run, { runId, code, ...extra }),
  };
}

const waitFor = async (condition: () => boolean, timeoutMs = 2000): Promise<void> => {
  const deadline = performance.now() + timeoutMs;
  while (!condition()) {
    if (performance.now() > deadline) throw new Error('condition not met in time');
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
};

describe('engine protocol contract (JS engine, Browser environment)', () => {
  it('should declare the Browser environment on initialize', async () => {
    const { client } = openSession();
    const result = await client.sendRequest<InitializeResult>(Methods.initialize, { protocolVersion: PROTOCOL_VERSION }).result;
    expect(result.capabilities.environments).toEqual(['browser']);
  });

  it('should send values, console output and logpoints by line', async () => {
    const session = openSession();
    const result = await session.run('r1', "const a = 1 + 2\na\nconsole.info('hi', a)\nconst b = a * 2 //?", { logpoints: [1] }).result;
    expect(result.status).toBe('completed');
    expect(session.entries.get('r1')).toEqual([
      { line: 1, source: 'logpoint', value: { kind: 'number', value: '3' } },
      { line: 2, source: 'auto-log', value: { kind: 'number', value: '3' } },
      { line: 3, source: 'console', level: 'info', args: [{ kind: 'string', value: 'hi' }, { kind: 'number', value: '3' }] },
      { line: 4, source: 'magic-comment', value: { kind: 'number', value: '6' } },
    ]);
  });

  it('should put a runtime error on its tab line through the source map', async () => {
    const session = openSession();
    const result = await session.run('r1', 'const user: { name?: { first: string } } = {}\n\nuser.name!.first').result;
    expect(result.status).toBe('failed');
    expect(session.errors.get('r1')).toEqual([expect.objectContaining({ kind: 'runtime', name: 'TypeError', line: 3 })]);
    expect(session.errors.get('r1')?.[0]?.stack).toContain('__entry__.tsx:3:');
  });

  it('should report a syntax error without loading a page', async () => {
    const session = openSession();
    const result = await session.run('r1', '1 + 1\nconst a =').result;
    expect(result.status).toBe('failed');
    expect(session.errors.get('r1')).toEqual([expect.objectContaining({ kind: 'syntax', line: 2 })]);
    expect(session.page.loads()).toBe(0);
  });

  it('should complete when the module body settles and keep sending what the page does later', async () => {
    const session = openSession();
    const result = await session.run('r1', "const timer = setTimeout(() => console.log('later'), 50)\n'now'").result;
    expect(result.status).toBe('completed');
    expect(session.entries.get('r1')).toHaveLength(1);
    await waitFor(() => (session.entries.get('r1')?.length ?? 0) === 2);
    expect(session.entries.get('r1')?.[1]).toEqual({ line: 1, source: 'console', level: 'log', args: [{ kind: 'string', value: 'later' }] });
  });

  it('should report an error thrown later by a timer as a run error', async () => {
    const session = openSession();
    await session.run('r1', "setTimeout(() => {\n  throw new Error('late boom')\n}, 20)").result;
    await waitFor(() => (session.errors.get('r1')?.length ?? 0) === 1);
    expect(session.errors.get('r1')).toEqual([expect.objectContaining({ name: 'Error', message: 'late boom', line: 2 })]);
  });

  it('should stop an endless loop and run the next code in a fresh page', async () => {
    const session = openSession();
    const run = session.run('r1', 'globalThis.leftover = 1\nfor (;;) {}');
    await new Promise((resolve) => setTimeout(resolve, 100));
    session.client.sendNotification(Methods.cancelRequest, { id: run.id });
    await expect(run.result).resolves.toMatchObject({ status: 'stopped' });
    const next = await session.run('r2', 'typeof globalThis.leftover').result;
    expect(next.status).toBe('completed');
    expect(session.entries.get('r2')).toEqual([{ line: 1, source: 'auto-log', value: { kind: 'string', value: 'undefined' } }]);
  });

  it('should supersede a looping run with the next one', async () => {
    const session = openSession();
    const first = session.run('r1', 'for (;;) {}');
    await new Promise((resolve) => setTimeout(resolve, 100));
    const second = session.run('r2', '2 + 2');
    await expect(first.result).resolves.toMatchObject({ status: 'superseded' });
    await expect(second.result).resolves.toMatchObject({ status: 'completed' });
    expect(session.entries.get('r2')).toEqual([{ line: 1, source: 'auto-log', value: { kind: 'number', value: '4' } }]);
  });

  it('should stop a loop with the loop guard on the loop line', async () => {
    const session = openSession();
    const byTime = await session.run('r1', 'let n = 0\nwhile (true) n++', { loopGuard: { timeMs: 200 } }).result;
    expect(byTime.status).toBe('failed');
    expect(session.errors.get('r1')).toEqual([expect.objectContaining({ name: 'LoopGuardError', line: 2 })]);
    const byCount = await session.run('r2', '\nfor (let i = 0; ; i++) {}', { loopGuard: { iterations: 1000 } }).result;
    expect(byCount.status).toBe('failed');
    expect(session.errors.get('r2')).toEqual([expect.objectContaining({ name: 'LoopGuardError', line: 2 })]);
  });

  it("should show a loop the loop guard stopped at its tab line, without the guard's own frame", async () => {
    const session = openSession();
    await session.run('r1', 'let n = 0\nwhile (true) n++', { loopGuard: { timeMs: 200 } }).result;
    expect(session.errors.get('r1')?.[0]?.stack).toMatch(/^LoopGuardError: [^\n]*\n {4}at (?:.* \()?__entry__\.tsx:2:\d+\)?$/);
  });

  it('should open a value of the run with value/expand', async () => {
    const session = openSession();
    await session.run('r1', 'Object.fromEntries(Array.from({ length: 300 }, (_, i) => [`k${i}`, i]))').result;
    const value = session.entries.get('r1')?.[0]?.value as { handle?: number };
    const page = await session.client.sendRequest<ValueExpansion>(Methods.valueExpand, { runId: 'r1', handle: value.handle, offset: 100, limit: 10 }).result;
    expect(page.kind === 'children' ? [page.total, page.children[0]?.name] : []).toEqual([300, 'k100']);
  });

  it('should import a package from the store through its bundle', async () => {
    const session = openSession(packageStore());
    const result = await session.run('r1', "import { greet } from 'greeter'\ngreet('ann')").result;
    expect(result.status).toBe('completed');
    expect(session.entries.get('r1')).toEqual([{ line: 2, source: 'auto-log', value: { kind: 'string', value: 'hi ann' } }]);
  });

  it('should fail a missing package on the line that imports it, without loading a page', async () => {
    const session = openSession(packageStore());
    const result = await session.run('r1', "1 + 1\nimport { chunk } from 'lodash-es'\nchunk([1, 2], 1)").result;
    expect(result.status).toBe('failed');
    expect(session.errors.get('r1')).toEqual([{ kind: 'runtime', name: 'Error', message: "Cannot find package 'lodash-es'. Install it in the Packages panel.", line: 2 }]);
    expect(session.page.loads()).toBe(0);
  });

  it('should not provide require or process', async () => {
    const session = openSession();
    await session.run('r1', '[typeof require, typeof process]').result;
    // The stand-in page is a worker thread, which has process; the real page has neither (E2E).
    expect(session.entries.get('r1')?.[0]?.value).toMatchObject({ kind: 'array', items: [{ kind: 'string', value: 'undefined' }, expect.anything()] });
  });
});

// Browser + Node: the page has Node; imports go through require.
describe('engine protocol contract (JS engine, Browser + Node environment)', () => {
  it('should declare the Browser + Node environment', async () => {
    const { client } = openSession(undefined, true);
    const result = await client.sendRequest<InitializeResult>(Methods.initialize, { protocolVersion: PROTOCOL_VERSION }).result;
    expect(result.capabilities.environments).toEqual(['browser-node']);
  });

  it('should import Node modules and a package from the store through require, with the app variables', async () => {
    const session = openSession(packageStore(), true, () => ({ GREETING: 'hello' }));
    const code = ["import { basename } from 'node:path'", "import fs from 'fs'", "import { greet } from 'greeter'", "[basename('/tmp/a.txt'), typeof fs.readFileSync, greet('ann'), process.env.GREETING]"].join('\n');
    const result = await session.run('r1', code).result;
    expect(result.status).toBe('completed');
    expect(session.entries.get('r1')?.[0]?.value).toMatchObject({
      kind: 'array',
      items: [{ value: 'a.txt' }, { value: 'function' }, { value: 'hi ann' }, { value: 'hello' }],
    });
  });

  it('should fail a missing package on its import line in Node words', async () => {
    const session = openSession(packageStore(), true);
    const result = await session.run('r1', "import dayjs from 'dayjs'\ndayjs()").result;
    expect(result.status).toBe('failed');
    expect(session.errors.get('r1')).toEqual([{ kind: 'runtime', name: 'Error', message: "Cannot find package 'dayjs'. Install it in the Packages panel.", line: 1 }]);
  });
});
