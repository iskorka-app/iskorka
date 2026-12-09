import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { MessageChannel } from 'node:worker_threads';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import { loadGleamCompiler } from '@iskorka/engine-gleam/compiler';
import type { CompileResult, CompileTarget, GleamCompiler } from '@iskorka/engine-gleam/compiler';
import { readVendorLabels } from '@iskorka/engine-gleam/record-labels';
import { loadScriptParser } from '@iskorka/engine-gleam/script-parser';
import type { ScriptParser } from '@iskorka/engine-gleam/script-parser';
import { vendorPaths } from '@iskorka/engine-gleam/vendor';
import { Methods, PROTOCOL_VERSION, createConnection, nodePortTransport } from '@iskorka/engine-protocol';
import type { Connection, Diagnostic, Entry, InitializeResult, RunDiagnosticsParams, RunEntriesParams, RunErrorParams, RunResult } from '@iskorka/engine-protocol';

import type { BeamBridge } from '../src/engine/beam-bridge.ts';
import { startGleamBeamBridge } from '../src/engine/gleam-beam-bridge.ts';
import { ensureRunner } from '../src/main/beam/runner-build.ts';
import type { RunnerLaunch } from '../src/main/beam/runner-build.ts';
import { findToolchain } from '../src/main/beam/toolchain.ts';

// The engine host of a Gleam tab on the BEAM as the renderer sees it: the
// real compiler in process, the real runner built with this machine's
// Elixir; skipped where there is none.
const SOURCES = fileURLToPath(new URL('../../../engines/beam', import.meta.url));
const found = await findToolchain({ searchFolders: (process.env.PATH ?? '').split(path.delimiter) });
const cache = mkdtempSync(path.join(os.tmpdir(), 'iskorka-gleam-beam-bridge-'));
let launch: RunnerLaunch | null = null;
let parser: ScriptParser;
let compiler: GleamCompiler;

/** A compile that waits for `release()` first, to act while a run compiles. */
interface Gate {
  compile: (module: string, target: CompileTarget) => Promise<CompileResult | null>;
  release: () => void;
}

interface Session {
  client: Connection;
  bridge: BeamBridge;
  folder: string;
  entries: Map<string, Entry[]>;
  errors: Map<string, RunErrorParams['error'][]>;
  diagnostics: Map<string, Diagnostic[][]>;
  run: (runId: string, code: string) => { id: number; result: Promise<RunResult> };
}

let sessions: Session[] = [];

beforeAll(async () => {
  parser = await loadScriptParser();
  compiler = await loadGleamCompiler(vendorPaths);
  if (found.ok) launch = (await ensureRunner({ toolchain: found.toolchain, sources: SOURCES, gleamErlang: vendorPaths.erlangModules, cache })).launch;
}, 120_000);

afterEach(async () => {
  const closing = sessions;
  sessions = [];
  for (const session of closing) {
    session.client.dispose();
    await session.bridge.close();
    rmSync(session.folder, { recursive: true, force: true });
  }
});

afterAll(() => {
  compiler.dispose();
  rmSync(cache, { recursive: true, force: true });
});

const compileNow = (module: string, target: CompileTarget): Promise<CompileResult> => Promise.resolve(compiler.compile(module, target));

function gate(): Gate {
  let open: () => void = () => undefined;
  const opened = new Promise<void>((resolve) => (open = resolve));
  return {
    compile: async (module, target) => {
      await opened;
      return compiler.compile(module, target);
    },
    release: () => open(),
  };
}

function openSession(options: { unavailable?: string; compile?: Gate['compile'] } = {}): Session {
  const folder = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'iskorka-gleam-beam-tab-')));
  const { port1, port2 } = new MessageChannel();
  const bridge = startGleamBeamBridge({
    client: nodePortTransport(port1),
    launch: options.unavailable ? null : launch,
    ...(options.unavailable ? { unavailable: options.unavailable } : {}),
    workingDirectory: folder,
    environment: {},
    parser,
    compile: options.compile ?? compileNow,
    labels: readVendorLabels(vendorPaths),
  });
  const client = createConnection(nodePortTransport(port2));
  const entries = new Map<string, Entry[]>();
  const errors = new Map<string, RunErrorParams['error'][]>();
  const diagnostics = new Map<string, Diagnostic[][]>();
  client.onNotification(Methods.runEntries, (params: RunEntriesParams) => entries.set(params.runId, [...(entries.get(params.runId) ?? []), ...params.entries]));
  client.onNotification(Methods.runError, (params: RunErrorParams) => errors.set(params.runId, [...(errors.get(params.runId) ?? []), params.error]));
  client.onNotification(Methods.runDiagnostics, (params: RunDiagnosticsParams) => diagnostics.set(params.runId, [...(diagnostics.get(params.runId) ?? []), params.diagnostics]));
  const session: Session = { client, bridge, folder, entries, errors, diagnostics, run: (runId, code) => client.sendRequest<RunResult>(Methods.run, { runId, code }) };
  sessions.push(session);
  return session;
}

const initialize = (session: Session): Promise<InitializeResult> => session.client.sendRequest<InitializeResult>(Methods.initialize, { protocolVersion: PROTOCOL_VERSION }).result;

const shown = (session: Session, runId: string) => (session.entries.get(runId) ?? []).map((entry) => [entry.line, entry.source, entry.value ?? entry.args]);
const texts = (session: Session, runId: string) =>
  (session.entries.get(runId) ?? []).flatMap((entry) => (entry.source === 'console' ? (entry.args ?? []).flatMap((arg) => (arg.kind === 'string' ? [arg.value] : [])) : []));
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe.skipIf(!found.ok)('Gleam on the BEAM engine host', () => {
  it('should describe a Gleam engine and run the tab on the BEAM with values, output and echo by line', async () => {
    const session = openSession();
    expect(await initialize(session)).toMatchObject({
      engine: { id: 'gleam' },
      capabilities: { languages: ['gleam'], environments: ['gleam-beam'], magicComments: { line: '//?' }, loopGuard: false },
    });
    const code = 'import gleam/io\nimport gleam/list\nio.println("hi")\nlet xs = list.map([1, 2, 3], fn(x) { x * 2 }) //?\necho xs as "xs"\nlist.length(xs)';
    expect(await session.run('values', code).result).toMatchObject({ status: 'completed' });
    const doubled = { kind: 'array', length: 3, items: [{ kind: 'number', value: '2' }, { kind: 'number', value: '4' }, { kind: 'number', value: '6' }] };
    expect(shown(session, 'values')).toEqual([
      [3, 'console', [{ kind: 'string', value: 'hi' }]],
      [4, 'magic-comment', doubled],
      [5, 'console', doubled],
      [6, 'auto-log', { kind: 'number', value: '3' }],
    ]);
    expect(session.entries.get('values')?.[2]?.args).toEqual([{ kind: 'string', value: 'xs' }]);
  }, 60_000);

  it("should report a failed let assert on the tab's line, with the value it got", async () => {
    const session = openSession();
    await initialize(session);
    expect(await session.run('assert', 'let x = 1\nlet assert Ok(y) = Error(x)\ny').result).toMatchObject({ status: 'failed' });
    expect(session.errors.get('assert')).toEqual([{ kind: 'runtime', name: 'let assert', line: 2, message: 'Pattern match failed, no pattern matched the value.\nValue: Error(1)' }]);
  }, 60_000);

  it('should fail a run that does not compile without the runner, and keep its diagnostics', async () => {
    const session = openSession();
    await initialize(session);
    expect(await session.run('typo', 'let a = 1\na + "x"').result).toMatchObject({ status: 'failed' });
    expect(session.errors.get('typo')).toEqual([expect.objectContaining({ kind: 'syntax', name: 'Gleam', line: 2 })]);
    expect(session.diagnostics.get('typo')).toEqual([[expect.objectContaining({ line: 2, severity: 'error', source: 'compiler' })]]);
  }, 60_000);

  it("should keep the compiler's warnings when the runner is done", async () => {
    const session = openSession();
    await initialize(session);
    expect(await session.run('warned', 'fn f() {\n  let unused = 1\n  2\n}\nf()').result).toMatchObject({ status: 'completed' });
    // The runner's own (empty) run/diagnostics comes after its answer: it must not replace the compiler's.
    await sleep(300);
    expect(session.diagnostics.get('warned')).toEqual([[expect.objectContaining({ line: 2, severity: 'warning', message: expect.stringContaining('Unused variable') })]]);
    expect(shown(session, 'warned')).toEqual([[5, 'auto-log', { kind: 'number', value: '2' }]]);
  }, 60_000);

  it('should run processes of gleam_erlang and show what they print', async () => {
    const session = openSession();
    await initialize(session);
    const code = 'import gleam/erlang/process\nimport gleam/io\nlet subject = process.new_subject()\nprocess.spawn(fn() {\n  io.println("child")\n  process.send(subject, 42)\n})\nprocess.receive(subject, 1000)';
    expect(await session.run('processes', code).result).toMatchObject({ status: 'completed' });
    expect(texts(session, 'processes')).toContain('child');
    expect(shown(session, 'processes').at(-1)).toEqual([8, 'auto-log', { kind: 'object', typeName: 'Ok', size: 1, properties: [{ key: '0', value: { kind: 'number', value: '42' } }] }]);
  }, 60_000);

  it("should write the tab's records with their labels, as the JS target does", async () => {
    const session = openSession();
    await initialize(session);
    const code = 'import gleam/dict\nimport gleam/option\npub type User {\n  User(name: String, age: Int)\n}\nUser("Ann", 31)\n[72, 105]\ndict.from_list([#("a", 1)])\noption.Some(1.0)';
    expect(await session.run('records', code).result).toMatchObject({ status: 'completed' });
    expect(shown(session, 'records')).toEqual([
      [6, 'auto-log', { kind: 'object', typeName: 'User', size: 2, properties: [{ key: 'name', value: { kind: 'string', value: 'Ann' } }, { key: 'age', value: { kind: 'number', value: '31' } }] }],
      [7, 'auto-log', { kind: 'array', length: 2, items: [{ kind: 'number', value: '72' }, { kind: 'number', value: '105' }] }],
      [8, 'auto-log', { kind: 'map', typeName: 'Dict', size: 1, entries: [{ key: { kind: 'string', value: 'a' }, value: { kind: 'number', value: '1' } }] }],
      [9, 'auto-log', { kind: 'object', typeName: 'Some', size: 1, properties: [{ key: '0', value: { kind: 'number', value: '1.0' } }] }],
    ]);
  }, 60_000);

  it('should stop a busy run and run the next one', async () => {
    const session = openSession();
    await initialize(session);
    const busy = session.run('busy', 'fn spin(n: Int) -> Int {\n  spin(n + 1)\n}\nspin(0)');
    await sleep(500);
    session.client.sendNotification(Methods.cancelRequest, { id: busy.id });
    expect(await busy.result).toMatchObject({ status: 'stopped' });
    expect(await session.run('after', '1 + 1').result).toMatchObject({ status: 'completed' });
    expect(shown(session, 'after')).toEqual([[1, 'auto-log', { kind: 'number', value: '2' }]]);
  }, 60_000);

  it('should answer a run stopped while it compiles, and never send it to the runner', async () => {
    const compile = gate();
    const session = openSession({ compile: compile.compile });
    await initialize(session);
    const run = session.run('cancelled', 'import gleam/io\nio.println("ran")');
    await sleep(50);
    session.client.sendNotification(Methods.cancelRequest, { id: run.id });
    expect(await run.result).toMatchObject({ status: 'stopped' });
    compile.release();
    await sleep(300);
    expect(session.entries.get('cancelled')).toBeUndefined();
  }, 60_000);

  it('should answer a run a newer one replaced while it compiled, and run only the newer', async () => {
    const compile = gate();
    const session = openSession({ compile: compile.compile });
    await initialize(session);
    const older = session.run('older', 'import gleam/io\nio.println("older")');
    await sleep(50);
    const newer = session.run('newer', 'import gleam/io\nio.println("newer")');
    expect(await older.result).toMatchObject({ status: 'superseded' });
    compile.release();
    expect(await newer.result).toMatchObject({ status: 'completed' });
    expect(texts(session, 'newer')).toEqual(['newer']);
    expect(session.entries.get('older')).toBeUndefined();
  }, 60_000);

  it('should fail the run whose VM dies and run the next one in a fresh VM', async () => {
    const session = openSession();
    await initialize(session);
    const code = '@external(erlang, "erlang", "halt")\nfn halt(status: Int) -> Nil\nhalt(7)';
    expect(await session.run('crash', code).result).toMatchObject({ status: 'failed' });
    expect(session.errors.get('crash')).toEqual([expect.objectContaining({ name: 'RunnerExit', message: expect.stringContaining('exit code 7') })]);
    expect(await session.run('after', '1 + 1').result).toMatchObject({ status: 'completed' });
  }, 60_000);

  it("should say why it cannot run without Elixir as an Elixir tab does, and still show the compiler's errors", async () => {
    const session = openSession({ unavailable: 'Elixir is not installed, or not where the app looks (Settings → Elixir)' });
    await expect(initialize(session)).rejects.toThrow('Elixir is not installed');
    expect(await session.run('no-vm', '1 + 1').result).toMatchObject({ status: 'failed' });
    expect(session.errors.get('no-vm')).toEqual([{ kind: 'runtime', name: 'ElixirUnavailable', message: 'Elixir is not installed, or not where the app looks (Settings → Elixir)' }]);
    expect(await session.run('typo', '1 + "x"').result).toMatchObject({ status: 'failed' });
    expect(session.errors.get('typo')).toEqual([expect.objectContaining({ kind: 'syntax', name: 'Gleam' })]);
  }, 60_000);
});
