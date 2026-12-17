import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { MessageChannel } from 'node:worker_threads';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import { vendorPaths } from '@iskorka/engine-gleam/vendor';
import { ErrorCodes, Methods, PROTOCOL_VERSION, createConnection, nodePortTransport } from '@iskorka/engine-protocol';
import type { Connection, Entry, InitializeResult, RunEntriesParams, RunErrorParams, RunResult } from '@iskorka/engine-protocol';

import { startBeamBridge } from '../src/engine/beam-bridge.ts';
import type { BeamBridge } from '../src/engine/beam-bridge.ts';
import { ensureRunner } from '../src/main/beam/runner-build.ts';
import type { RunnerLaunch } from '../src/main/beam/runner-build.ts';
import { findToolchain } from '../src/main/beam/toolchain.ts';

// The engine host of an Elixir tab as any client sees it, against the real
// runner; skipped where Elixir is not installed.
const SOURCES = fileURLToPath(new URL('../../../engines/beam', import.meta.url));
const found = await findToolchain({ searchFolders: (process.env.PATH ?? '').split(path.delimiter) });
const cache = mkdtempSync(path.join(os.tmpdir(), 'iskorka-beam-bridge-'));
let launch: RunnerLaunch | null = null;

interface Session {
  client: Connection;
  bridge: BeamBridge;
  folder: string;
  entries: Map<string, Entry[]>;
  errors: Map<string, RunErrorParams['error'][]>;
  run: (runId: string, code: string) => { id: number; result: Promise<RunResult> };
}

let sessions: Session[] = [];

beforeAll(async () => {
  if (found.ok) launch = (await ensureRunner({ toolchain: found.toolchain, sources: SOURCES, gleamErlang: vendorPaths.erlangModules, cache })).launch;
}, 120_000);

afterEach(async () => {
  const closing = sessions;
  sessions = [];
  for (const session of closing) {
    session.client.dispose();
    // The VM's working folder can be removed once it has exited (Windows locks it until then).
    await session.bridge.close();
    rmSync(session.folder, { recursive: true, force: true });
  }
});

afterAll(() => rmSync(cache, { recursive: true, force: true }));

function openSession(options: { environment?: Record<string, string>; unavailable?: string; launchEnvironment?: Record<string, string> } = {}): Session {
  const folder = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'iskorka-beam-tab-')));
  const { port1, port2 } = new MessageChannel();
  const bridge = startBeamBridge({
    client: nodePortTransport(port1),
    launch: options.unavailable || !launch ? null : { ...launch, ...(options.launchEnvironment ? { environment: options.launchEnvironment } : {}) },
    ...(options.unavailable ? { unavailable: options.unavailable } : {}),
    workingDirectory: folder,
    environment: options.environment ?? {},
  });
  const client = createConnection(nodePortTransport(port2));
  const entries = new Map<string, Entry[]>();
  const errors = new Map<string, RunErrorParams['error'][]>();
  client.onNotification(Methods.runEntries, (params: RunEntriesParams) => entries.set(params.runId, [...(entries.get(params.runId) ?? []), ...params.entries]));
  client.onNotification(Methods.runError, (params: RunErrorParams) => errors.set(params.runId, [...(errors.get(params.runId) ?? []), params.error]));
  const session: Session = { client, bridge, folder, entries, errors, run: (runId, code) => client.sendRequest<RunResult>(Methods.run, { runId, code }) };
  sessions.push(session);
  return session;
}

async function initialize(session: Session): Promise<InitializeResult> {
  return session.client.sendRequest<InitializeResult>(Methods.initialize, { protocolVersion: PROTOCOL_VERSION }).result;
}

const values = (session: Session, runId: string) => (session.entries.get(runId) ?? []).map((entry) => [entry.line, entry.value ?? entry.args]);

describe.skipIf(!found.ok)('BEAM engine host', () => {
  it('should describe the Elixir engine and run code with values by line', async () => {
    const session = openSession();
    expect(await initialize(session)).toMatchObject({ protocolVersion: '0.4', engine: { id: 'elixir' }, capabilities: { languages: ['elixir'], environments: ['beam'] } });
    expect(await session.run('r1', 'Enum.map([1, 2, 3], &(&1 * 2))\n{:ok, 1}').result).toMatchObject({ status: 'completed' });
    expect(values(session, 'r1')).toEqual([
      [1, { kind: 'array', length: 3, items: [{ kind: 'number', value: '2' }, { kind: 'number', value: '4' }, { kind: 'number', value: '6' }] }],
      [2, { kind: 'tuple', size: 2, items: [{ kind: 'atom', text: ':ok' }, { kind: 'number', value: '1' }] }],
    ]);
  }, 60_000);

  // What the VM writes past the runner (:erlang.display_string, a NIF's printf); the runner itself shows `:erlang.display/1` on its line.
  it("should show the VM's raw output as entries without a line of the run", async () => {
    const session = openSession();
    await initialize(session);
    const code = ':erlang.display_string(:stdout, ~c"raw out\\n")\n:erlang.display_string(:stderr, ~c"raw err\\n")\n:ok';
    expect(await session.run('raw', code).result).toMatchObject({ status: 'completed' });
    await expect
      .poll(() => (session.entries.get('raw') ?? []).filter((entry) => entry.line === null).map((entry) => [entry.level, entry.args]))
      .toEqual(
        expect.arrayContaining([
          ['log', [{ kind: 'string', value: 'raw out' }]],
          ['error', [{ kind: 'string', value: 'raw err' }]],
        ]),
      );
  }, 60_000);

  it('should fail the run whose VM dies, say why, and run the next code in a fresh VM', async () => {
    const session = openSession();
    await initialize(session);
    expect(await session.run('crash', 'System.halt(7)').result).toMatchObject({ status: 'failed' });
    expect(session.errors.get('crash')).toEqual([expect.objectContaining({ name: 'RunnerExit', message: expect.stringContaining('exit code 7') })]);
    expect(await session.run('after', '1 + 1').result).toMatchObject({ status: 'completed' });
    expect(values(session, 'after')).toEqual([[1, { kind: 'number', value: '2' }]]);
  }, 60_000);

  it('should take a fresh VM without a failure when the runner asks for one between runs', async () => {
    const session = openSession();
    await initialize(session);
    // Exit code 3 is the runner's own request for a fresh VM; here a process of the run makes it after the run answered.
    expect(await session.run('asks', 'spawn(fn -> Process.sleep(200); System.halt(3) end)\n:ok').result).toMatchObject({ status: 'completed' });
    await new Promise((resolve) => setTimeout(resolve, 600));
    expect(await session.run('fresh', ':fresh').result).toMatchObject({ status: 'completed' });
    expect(session.errors.get('asks')).toBeUndefined();
    expect(values(session, 'fresh')).toEqual([[1, { kind: 'atom', text: ':fresh' }]]);
  }, 60_000);

  it('should stop a run that never ends', async () => {
    const session = openSession();
    await initialize(session);
    const run = session.run('forever', 'Process.sleep(:infinity)');
    await new Promise((resolve) => setTimeout(resolve, 300));
    session.client.sendNotification(Methods.cancelRequest, { id: run.id });
    expect(await run.result).toMatchObject({ status: 'stopped' });
    expect(await session.run('next', ':next').result).toMatchObject({ status: 'completed' });
  }, 60_000);

  it('should run in the working folder and see new environment variables in a fresh VM', async () => {
    const session = openSession({ environment: { GREETING: 'hello' } });
    await initialize(session);
    await session.run('env1', 'File.cwd!()\nSystem.get_env("GREETING")').result;
    const cwd = session.entries.get('env1')?.find((entry) => entry.line === 1)?.value;
    // Elixir writes c:/Users/… on Windows: the same folder as C:\Users\….
    expect(cwd?.kind === 'string' && path.relative(session.folder, cwd.value)).toBe('');
    expect(values(session, 'env1')[1]).toEqual([2, { kind: 'string', value: 'hello' }]);
    session.bridge.setEnvironment({ GREETING: 'bonjour' });
    await session.run('env2', 'System.get_env("GREETING")').result;
    expect(values(session, 'env2')).toEqual([[1, { kind: 'string', value: 'bonjour' }]]);
  }, 60_000);

  it('should send a run that changes the packages to a fresh VM, as one run for the tab', async () => {
    const packages = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'iskorka-beam-packages-')));
    const fixture = (name: string) => path.join(SOURCES, 'test', 'fixtures', 'mix_install', name).replaceAll('\\', '/');
    const install = (name: string) => `Mix.install([{:${name}, path: "${fixture(name)}"}])`;
    try {
      const session = openSession({ launchEnvironment: { MIX_HOME: path.join(packages, 'mix-home'), MIX_INSTALL_DIR: path.join(packages, 'installs') } });
      await initialize(session);
      expect(await session.run('greeter', `${install('greeter')}\nGreeter.hello("you")`).result).toMatchObject({ status: 'completed' });
      expect(await session.run('parting', `${install('parting')}\nParting.bye("you")`).result).toMatchObject({ status: 'completed' });
      expect(values(session, 'parting').at(-1)).toEqual([2, { kind: 'string', value: 'bye, you' }]);
      expect(session.errors.get('parting')).toBeUndefined();
    } finally {
      rmSync(packages, { recursive: true, force: true });
    }
  }, 120_000);

  it("should give the VM the launch's variables, the tab's own winning", async () => {
    const session = openSession({ launchEnvironment: { MIX_HOME: '/from/launch', HEX_HOME: '/from/launch' }, environment: { HEX_HOME: '/from/tab' } });
    await initialize(session);
    await session.run('launch-env', 'System.get_env("MIX_HOME")\nSystem.get_env("HEX_HOME")').result;
    expect(values(session, 'launch-env')).toEqual([
      [1, { kind: 'string', value: '/from/launch' }],
      [2, { kind: 'string', value: '/from/tab' }],
    ]);
  }, 60_000);
});

describe.skipIf(process.platform === 'win32')('BEAM engine host with a VM that dies at once', () => {
  it('should stop starting VMs after three quick deaths and say so', async () => {
    const folder = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'iskorka-beam-tab-')));
    const { port1, port2 } = new MessageChannel();
    const bridge = startBeamBridge({
      client: nodePortTransport(port1),
      launch: { command: '/bin/sh', args: ['-c', 'echo "erts crashed" >&2; exit 1'], protocolFd: 3 },
      workingDirectory: folder,
      environment: {},
    });
    const client = createConnection(nodePortTransport(port2));
    try {
      await expect
        .poll(() => client.sendRequest(Methods.initialize, { protocolVersion: PROTOCOL_VERSION }).result.then(() => 'answered', (error: { code: number; message: string }) => `${error.code} ${error.message}`), {
          timeout: 10_000,
        })
        .toMatch(new RegExp(`^${ErrorCodes.engineUnavailable} The BEAM VM keeps stopping`));
    } finally {
      client.dispose();
      await bridge.close();
      rmSync(folder, { recursive: true, force: true });
    }
  });
});

describe.skipIf(process.platform === 'win32')('BEAM engine host with a VM that asks for a fresh one on every run', () => {
  // 3: a fresh VM (a run killed while installing waits in the runner); 4: the run that was going in a fresh VM.
  it.each([3, 4])('should send a waiting run to a fresh VM once on exit status %i, then fail it and say why', async (status) => {
    const folder = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'iskorka-beam-tab-')));
    const { port1, port2 } = new MessageChannel();
    const bridge = startBeamBridge({
      client: nodePortTransport(port1),
      launch: { command: '/bin/sh', args: ['-c', `sleep 0.5; exit ${String(status)}`], protocolFd: 3 },
      workingDirectory: folder,
      environment: {},
    });
    const client = createConnection(nodePortTransport(port2));
    const errors: RunErrorParams['error'][] = [];
    client.onNotification(Methods.runError, (params: RunErrorParams) => errors.push(params.error));
    try {
      const result = await client.sendRequest<RunResult>(Methods.run, { runId: 'again', code: 'Mix.install([])' }).result;
      expect(result).toMatchObject({ status: 'failed' });
      expect(errors).toEqual([expect.objectContaining({ name: 'RunnerExit', message: expect.stringMatching(/fresh VM.*again/) })]);
    } finally {
      client.dispose();
      await bridge.close();
      rmSync(folder, { recursive: true, force: true });
    }
  }, 20_000);
});

describe('BEAM engine host without Elixir', () => {
  it('should answer initialize and run with why Elixir is not there', async () => {
    const session = openSession({ unavailable: 'Elixir is not installed' });
    await expect(initialize(session)).rejects.toMatchObject({ code: ErrorCodes.engineUnavailable, message: 'Elixir is not installed' });
    expect(await session.run('r1', '1 + 1').result).toEqual({ status: 'failed', durationMs: 0 });
    expect(session.errors.get('r1')).toEqual([{ kind: 'runtime', name: 'ElixirUnavailable', message: 'Elixir is not installed' }]);
  });
});
