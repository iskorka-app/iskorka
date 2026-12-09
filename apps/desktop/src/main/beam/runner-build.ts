import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';

import { Methods, PROTOCOL_VERSION, stdioTransport } from '@iskorka/engine-protocol';
import type { JsonRpcMessage } from '@iskorka/engine-protocol';

import type { RunnerLaunch } from '../../shared/beam.ts';
import { commandFor, runCommand } from './toolchain.ts';
import type { Toolchain } from './toolchain.ts';

// The BEAM runner compiled with the user's own Elixir: `.beam` files built on
// one OTP do not load on an older one, so the app ships the runner's sources
// and compiles them once per toolchain.
//
// A build lives in `<cache>/<key>`; the key holds the OTP, ERTS and Elixir
// versions and a hash of the sources, so an app update or another Elixir
// gets a build of its own. mix writes only there: MIX_BUILD_PATH, MIX_HOME
// and HEX_HOME point into the cache, and the sources (read-only in a packaged
// app) and ~/.mix stay untouched. A build is compiled in a temporary folder
// and renamed into place, then started once: only a runner that answered
// `initialize` gets the `ok` mark, so a build cut short is made again.
//
// Gleam's libraries for BEAM tabs are built with it: mix.exs compiles the
// Erlang in BEAM_RUNNER_GLEAM_ERL into the runner, and the key holds a hash
// of those files too.


export type { RunnerLaunch };

export interface RunnerBuild {
  folder: string;
  launch: RunnerLaunch;
}

export class RunnerBuildError extends Error {
  /** What mix or the runner printed, for the settings and the Elixir tab. */
  readonly output: string;

  constructor(message: string, output = '') {
    super(message);
    this.name = 'RunnerBuildError';
    this.output = output;
  }
}

const COMPILE_TIMEOUT_MS = 60_000;
const HANDSHAKE_TIMEOUT_MS = 15_000;
/** The end of what mix printed is where its error is. */
const MAX_OUTPUT_CHARS = 8000;
const OK_MARK = 'ok';
const LAUNCH_FILE = 'launch.json';

/** Prints the launch command for the build's own paths; a file, so no code passes through cmd on Windows. */
const launchScript = (protocolFd: number): string => `IO.puts(BeamRunner.Launch.json(protocol_fd: ${protocolFd}))\n`;

/** The runner's fd for answers on this platform. */
export const protocolFdFor = (platform: string = process.platform): number => (platform === 'win32' ? 1 : 3);

async function sourceFiles(folder: string, relative = ''): Promise<string[]> {
  const entries = await readdir(path.join(folder, relative), { withFileTypes: true });
  const files = await Promise.all(
    entries.map(async (entry) => {
      const child = path.join(relative, entry.name);
      if (entry.isDirectory()) return sourceFiles(folder, child);
      return /\.(ex|exs)$/.test(entry.name) ? [child] : [];
    }),
  );
  return files.flat();
}

const erlangFiles = async (folder: string): Promise<string[]> => (await readdir(folder)).filter((name) => name.endsWith('.erl')).sort();

/** A hash of what the runner is built from: mix.exs and lib/, and the Erlang of Gleam's libraries. */
export async function sourcesHash(sources: string, gleamErlang: string): Promise<string> {
  const hash = createHash('sha256');
  const files = [
    ...['mix.exs', ...(await sourceFiles(sources, 'lib')).sort()].map((file) => ({ name: file.split(path.sep).join('/'), path: path.join(sources, file) })),
    ...(await erlangFiles(gleamErlang)).map((file) => ({ name: `gleam/${file}`, path: path.join(gleamErlang, file) })),
  ];
  for (const file of files) {
    hash.update(file.name);
    hash.update('\0');
    hash.update(await readFile(file.path));
    hash.update('\0');
  }
  return hash.digest('hex');
}

export async function buildKey(toolchain: Toolchain, sources: string, gleamErlang: string): Promise<string> {
  const versions = `otp${toolchain.otpRelease}-erts${toolchain.ertsVersion}-elixir${toolchain.elixirVersion}`.replace(/[^\w.-]+/g, '_');
  return `${versions}-${(await sourcesHash(sources, gleamErlang)).slice(0, 16)}`;
}

const tail = (text: string): string => (text.length > MAX_OUTPUT_CHARS ? `…${text.slice(-MAX_OUTPUT_CHARS)}` : text);

const exists = async (file: string): Promise<boolean> => {
  try {
    await stat(file);
    return true;
  } catch {
    return false;
  }
};

function mixEnv(toolchain: Toolchain, cache: string, buildPath: string, gleamErlang: string): NodeJS.ProcessEnv {
  return {
    ...process.env,
    PATH: toolchain.pathEnv,
    MIX_ENV: 'prod',
    MIX_BUILD_PATH: buildPath,
    MIX_HOME: path.join(cache, 'mix-home'),
    HEX_HOME: path.join(cache, 'hex-home'),
    BEAM_RUNNER_GLEAM_ERL: gleamErlang,
  };
}

/** Starts the built runner and waits for its answer to `initialize`: the build works on this machine. */
export function handshake(launch: RunnerLaunch, cwd: string, timeoutMs = HANDSHAKE_TIMEOUT_MS): Promise<void> {
  return new Promise((resolve, reject) => {
    const stdio: Array<'pipe' | 'ignore'> = launch.protocolFd === 3 ? ['pipe', 'pipe', 'pipe', 'pipe'] : ['pipe', 'pipe', 'pipe'];
    const runner = spawn(launch.command, launch.args, { cwd, stdio, windowsHide: true });
    let stderr = '';
    let settled = false;
    const finish = (error?: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      runner.stdin?.end();
      if (error) {
        runner.kill();
        reject(error);
      } else resolve();
    };
    const timer = setTimeout(() => finish(new RunnerBuildError('the runner did not answer initialize in time', stderr)), timeoutMs);
    runner.stderr?.on('data', (chunk: Buffer) => (stderr = tail(stderr + chunk.toString())));
    // A runner that dies before it reads makes the write fail with EPIPE; its exit is reported instead.
    runner.stdin?.on('error', () => undefined);
    const output = runner.stdio[launch.protocolFd];
    if (launch.protocolFd !== 1) runner.stdout?.on('data', () => undefined);
    if (!runner.stdin || !output || !('on' in output)) {
      finish(new RunnerBuildError('the runner has no protocol channel'));
      return;
    }
    const transport = stdioTransport({ input: runner.stdin, output, headerLineBreak: launch.protocolFd === 1 ? '\n' : '\r\n' });
    transport.onMessage((message: JsonRpcMessage) => {
      if ('id' in message && message.id === 1) finish('error' in message && message.error ? new RunnerBuildError(message.error.message, stderr) : undefined);
    });
    runner.on('error', (error) => finish(new RunnerBuildError(`the runner did not start: ${error.message}`, stderr)));
    runner.on('exit', (code) => finish(new RunnerBuildError(`the runner exited with ${String(code)} before it answered`, stderr)));
    transport.send({ jsonrpc: '2.0', id: 1, method: Methods.initialize, params: { protocolVersion: PROTOCOL_VERSION } });
  });
}

interface BuildInput {
  toolchain: Toolchain;
  sources: string;
  gleamErlang: string;
  cache: string;
  key: string;
  platform: string;
}

async function compile({ toolchain, sources, gleamErlang, cache, key, platform }: BuildInput): Promise<RunnerBuild> {
  const folder = path.join(cache, key);
  const temporary = path.join(cache, `${key}.tmp-${process.pid}-${Date.now()}`);
  await rm(folder, { recursive: true, force: true });
  await mkdir(temporary, { recursive: true });
  try {
    const compiled = await runCommand(commandFor(toolchain.mix, ['compile'], platform), {
      cwd: sources,
      env: mixEnv(toolchain, cache, path.join(temporary, 'build'), gleamErlang),
      timeoutMs: COMPILE_TIMEOUT_MS,
    });
    if (compiled.code !== 0) throw new RunnerBuildError('mix compile failed', tail(`${compiled.stdout}${compiled.stderr}`));
    await rename(temporary, folder);
  } catch (error) {
    await rm(temporary, { recursive: true, force: true });
    throw error;
  }
  // The launch command names the build's own folders, so it is printed after the rename.
  const protocolFd = protocolFdFor(platform);
  const script = path.join(folder, 'launch.exs');
  await writeFile(script, launchScript(protocolFd));
  const printed = await runCommand(commandFor(toolchain.mix, ['run', '--no-compile', '--no-start', script], platform), {
    cwd: sources,
    env: mixEnv(toolchain, cache, path.join(folder, 'build'), gleamErlang),
    timeoutMs: COMPILE_TIMEOUT_MS,
  });
  const line = printed.stdout
    .split(/\r?\n/)
    .reverse()
    .find((candidate) => candidate.startsWith('{'));
  if (printed.code !== 0 || !line) throw new RunnerBuildError('the runner did not print how to start it', tail(`${printed.stdout}${printed.stderr}`));
  const { command, args } = JSON.parse(line) as { command: string; args: string[] };
  const launch: RunnerLaunch = { command, args, protocolFd };
  await handshake(launch, folder);
  await writeFile(path.join(folder, LAUNCH_FILE), JSON.stringify(launch));
  await writeFile(path.join(folder, OK_MARK), new Date().toISOString());
  return { folder, launch };
}

/** Builds of other keys: an older app's or another Elixir's. */
async function dropOtherBuilds(cache: string, key: string): Promise<void> {
  const entries = await readdir(cache).catch(() => [] as string[]);
  await Promise.all(
    entries
      .filter((entry) => entry !== key && entry.startsWith('otp'))
      .map((entry) => rm(path.join(cache, entry), { recursive: true, force: true }).catch(() => undefined)),
  );
}

const inFlight = new Map<string, Promise<RunnerBuild>>();

export interface EnsureOptions {
  toolchain: Toolchain;
  /** The runner's sources: engines/beam in the repository. */
  sources: string;
  /** The Erlang of Gleam's libraries: erlang/erl of the Gleam vendor folder. */
  gleamErlang: string;
  cache: string;
  platform?: string;
}

/** The runner built for this toolchain and these sources: from the cache, or compiled now (once, however many ask). */
export async function ensureRunner({ toolchain, sources, gleamErlang, cache, platform = process.platform }: EnsureOptions): Promise<RunnerBuild> {
  const key = await buildKey(toolchain, sources, gleamErlang);
  const folder = path.join(cache, key);
  if ((await exists(path.join(folder, OK_MARK))) && (await exists(path.join(folder, LAUNCH_FILE)))) {
    const launch = JSON.parse(await readFile(path.join(folder, LAUNCH_FILE), 'utf8')) as RunnerLaunch;
    return { folder, launch };
  }
  const running = inFlight.get(key);
  if (running) return running;
  const build = (async () => {
    await mkdir(cache, { recursive: true });
    const built = await compile({ toolchain, sources, gleamErlang, cache, key, platform });
    await dropOtherBuilds(cache, key);
    return built;
  })();
  inFlight.set(key, build);
  try {
    return await build;
  } finally {
    inFlight.delete(key);
  }
}
