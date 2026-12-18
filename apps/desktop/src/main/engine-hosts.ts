import { BrowserWindow, MessageChannelMain, app, utilityProcess } from 'electron';
import type { UtilityProcess, WebContents } from 'electron';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { gleamExecutableName } from '@iskorka/engine-gleam/native-gleam';

import beamHostPath from '../engine/beam-host.ts?modulePath';
import engineHostPath from '../engine/engine-host.ts?modulePath';
import gleamBeamHostPath from '../engine/gleam-beam-host.ts?modulePath';
import gleamCompilerHostPath from '../engine/gleam-compiler-host.ts?modulePath';
import gleamHostPath from '../engine/gleam-host.ts?modulePath';
import gleamRunWorkerPath from '../engine/gleam-run-worker.ts?modulePath';
import runWorkerPath from '../engine/run-worker.ts?modulePath';
import type { RunnerLaunch } from '../shared/beam.ts';
import type {
  BeamHostSettings,
  EngineHostMessage,
  EngineHostSettings,
  GleamBeamHostSettings,
  GleamCompilerMessage,
  GleamCompilerReply,
  GleamHostSettings,
  HostEnvironment,
  PageRequest,
} from '../shared/engine-host-settings.ts';
import { ENGINE_PORT_CHANNEL } from '../shared/ipc.ts';
import type { EnginePortAnswer, ViewBounds } from '../shared/ipc.ts';
import { unpackedEsbuildBinary } from './esbuild-binary.ts';
import { GLEAM_PACKAGES_DIRECTORY, gleamJavascriptBuild } from './gleam-packages.ts';
import { reportMainError } from './main-errors.ts';
import { packageStoreDirectory as packageStorePath } from './package-installer.ts';
import { createRunnerPage } from './runner-pages.ts';
import type { RunnerPage } from './runner-pages.ts';

// The main build lands in out/main; the Browser page's preload and files are built beside it.
const mainDirectory = path.dirname(fileURLToPath(import.meta.url));
const RUNNER_PRELOAD_PATH = path.join(mainDirectory, '../preload/runner.cjs');
const RUNNER_FILES_DIRECTORY = path.join(mainDirectory, '../runner');
const BROWSER_DEPS_DIRECTORY = 'browser-deps';
const browserDepsDirectory = (): string => path.join(app.getPath('userData'), BROWSER_DEPS_DIRECTORY);

/**
 * The vendored Gleam compiler, prelude and stdlib:
 * the packaged app's resources, or the package's vendor/ four folders up
 * from the built main (apps/desktop/out/main).
 */
export const gleamVendorRoot = (): string =>
  app.isPackaged ? path.join(process.resourcesPath, 'gleam') : path.resolve(mainDirectory, '..', '..', '..', '..', 'packages', 'engine-gleam', 'vendor');

/**
 * The official gleam of the vendored compiler's version, which builds Hex
 * packages: the packaged app's resources, or what scripts/fetch-gleam.mjs
 * put in the package's native/ for this machine.
 */
export const gleamExecutable = (): string =>
  app.isPackaged
    ? path.join(process.resourcesPath, 'gleam-bin', gleamExecutableName())
    : path.resolve(mainDirectory, '..', '..', '..', '..', 'packages', 'engine-gleam', 'native', `${process.platform}-${process.arch}`, gleamExecutableName());

/** The Hex packages of Gleam tabs: a Gleam project in the profile (main/gleam-packages.ts). */
export const gleamPackagesRoot = (): string => path.join(app.getPath('userData'), GLEAM_PACKAGES_DIRECTORY);

/** The app's one Gleam compiler, while a Gleam tab has a host; it goes with the last one. */
let gleamCompiler: { process: UtilityProcess; clients: number } | undefined;
let nextReloadId = 1;

/**
 * Has the running Gleam compiler read the installed packages again, and
 * settles once it has: only then may a tab compile with the new set. With no
 * compiler running there is nothing to wait for; the next one reads them.
 */
export function reloadGleamPackages(): Promise<void> {
  const running = gleamCompiler?.process;
  if (!running) return Promise.resolve();
  const id = nextReloadId++;
  return new Promise((resolve) => {
    const settle = (): void => {
      running.off('message', answered);
      running.off('exit', settle);
      resolve();
    };
    const answered = (reply: GleamCompilerReply): void => {
      if (reply.type === 'packages-reloaded' && reply.id === id) settle();
    };
    running.on('message', answered);
    running.once('exit', settle);
    const message: GleamCompilerMessage = { type: 'compiler-reload-packages', id };
    running.postMessage(message);
  });
}
/** The hosts of Gleam tabs: if the compiler dies, each gets a port to a new one. */
const gleamHosts = new Set<UtilityProcess>();

function gleamCompilerPort(): Electron.MessagePortMain {
  if (!gleamCompiler) {
    const compilerProcess = utilityProcess.fork(gleamCompilerHostPath, [], { serviceName: 'iskorka-gleam-compiler' });
    const settings: GleamCompilerMessage = { type: 'compiler-settings', vendorRoot: gleamVendorRoot(), packagesRoot: gleamPackagesRoot() };
    compilerProcess.postMessage(settings);
    const started = { process: compilerProcess, clients: 0 };
    // Released, it is gone on purpose; died, the open Gleam tabs move to a new one.
    compilerProcess.once('exit', () => {
      if (gleamCompiler !== started) return;
      gleamCompiler = undefined;
      for (const host of gleamHosts) {
        if (host.pid === undefined) continue;
        const message: EngineHostMessage = { type: 'compiler-port' };
        host.postMessage(message, [gleamCompilerPort()]);
      }
    });
    gleamCompiler = started;
  }
  const { port1, port2 } = new MessageChannelMain();
  const connect: GleamCompilerMessage = { type: 'compiler-connect' };
  gleamCompiler.process.postMessage(connect, [port1]);
  gleamCompiler.clients += 1;
  return port2;
}

function releaseGleamCompiler(): void {
  if (!gleamCompiler) return;
  gleamCompiler.clients -= 1;
  if (gleamCompiler.clients > 0) return;
  const { process: compilerProcess } = gleamCompiler;
  gleamCompiler = undefined;
  if (compilerProcess.pid === undefined) compilerProcess.once('spawn', () => compilerProcess.kill());
  else compilerProcess.kill();
}

let packagedHostEnvironment: NodeJS.ProcessEnv | undefined;

/**
 * The environment of a JS engine host: the app's own, plus in a packaged app
 * where esbuild's executable lies outside the archive (main/esbuild-binary.ts).
 * The host takes the setting out again before any tab code runs.
 */
function engineHostEnvironment(): { env?: NodeJS.ProcessEnv } {
  if (!app.isPackaged) return {};
  packagedHostEnvironment ??= { ...process.env, ...esbuildBinaryEnvironment() };
  return { env: packagedHostEnvironment };
}

// A build without esbuild's executable still runs drafts: only bundling
// packages for a Browser tab needs it, and that reports esbuild's own error
// in the tab. Throwing here would take the whole main process down.
function esbuildBinaryEnvironment(): NodeJS.ProcessEnv {
  try {
    return { ESBUILD_BINARY_PATH: unpackedEsbuildBinary() };
  } catch (error) {
    console.error(`esbuild's executable is missing from this build: ${error instanceof Error ? error.message : String(error)}`);
    return {};
  }
}

/** A host that got no settings never answers its tab: say why, rather than lose it. */
const reportConnectFailure = (error: unknown): void => reportMainError(new Error('The engine for this tab did not start', { cause: error }), 'engine:connect');

interface EngineHost {
  process: UtilityProcess;
  /** The draft's page, for a Browser host. */
  page?: RunnerPage;
}

/** Each page gets a session of its own, so a new page never shares the renderer of the one it replaces. */
let pageCount = 0;

/** Engine host of each open draft, by `${webContents id}:${draft id}`. */
const hosts = new Map<string, EngineHost>();
/** Where the web view panel of each draft wants its page; a page made later (a new host) goes there too. */
const pagePlaces = new Map<string, ViewBounds | null>();

function placePage(contents: WebContents, key: string, page: RunnerPage): void {
  const window = BrowserWindow.fromWebContents(contents);
  if (window) page.place(window, pagePlaces.get(key) ?? null);
}
const trackedContents = new Set<number>();

const hostKey = (contents: WebContents, draftId: string): string => `${contents.id}:${draftId}`;

// kill() does nothing before the process has spawned (no pid yet), which left
// orphan hosts when a connect was cancelled at once (React StrictMode mounts).
// The page goes with its host.
function killHost({ process: host, page }: EngineHost): void {
  if (host.pid === undefined) host.once('spawn', () => host.kill());
  else host.kill();
  page?.destroy();
}

/** Answers a Browser host's page requests: a fresh document with its port, or a reset (Stop). */
function servePage(host: UtilityProcess, page: RunnerPage): void {
  host.on('message', (request: PageRequest) => {
    if (request.type !== 'page') return;
    const answer = (message: EngineHostMessage, ports: Electron.MessagePortMain[] = []): void => {
      if (host.pid !== undefined) host.postMessage(message, ports);
    };
    // Begun inside a promise, so a page that throws at once still gets its answer.
    const work = Promise.resolve().then(() => (request.action === 'fresh' ? page.freshPage().then((port) => [port]) : page.reset().then(() => [])));
    work.then(
      (ports) => answer({ type: 'page', id: request.id }, ports),
      (error: unknown) => answer({ type: 'page', id: request.id, error: error instanceof Error ? error.message : String(error) }),
    );
  });
}

function killHostsOf(contentsId: number): void {
  for (const [key, host] of hosts) {
    if (!key.startsWith(`${contentsId}:`)) continue;
    killHost(host);
    hosts.delete(key);
  }
  for (const key of pagePlaces.keys()) if (key.startsWith(`${contentsId}:`)) pagePlaces.delete(key);
}

/** What the host of an Elixir tab gets: how to start the runner, or why there is none. */
export interface BeamLaunchAnswer {
  launch: RunnerLaunch | null;
  unavailable?: string;
}

// Starts a fresh engine host for one draft and wires a MessagePort between it
// and the renderer; main is not on the path of run traffic. The host runs in
// the draft's working directory (its own folder, or one the user chose). A
// reconnect replaces the previous host. The host gets its settings once the
// environment variables are loaded, so its first run already has them.
export function connectEngineHost(
  contents: WebContents,
  request: EnginePortAnswer,
  workingDirectory: string,
  environment: Promise<Record<string, string>>,
  runsIn: HostEnvironment | 'beam' | 'gleam-js' | 'gleam-beam',
  beamLaunch: () => Promise<BeamLaunchAnswer> = () => Promise.resolve({ launch: null, unavailable: 'Elixir is not available' }),
): void {
  const { draftId } = request;
  const key = hostKey(contents, draftId);
  const previous = hosts.get(key);
  if (previous) killHost(previous);
  if (!trackedContents.has(contents.id)) {
    trackedContents.add(contents.id);
    contents.once('destroyed', () => {
      killHostsOf(contents.id);
      trackedContents.delete(contents.id);
    });
  }

  if (runsIn === 'beam') {
    connectBeamHost(contents, request, key, workingDirectory, environment, beamLaunch);
    return;
  }
  if (runsIn === 'gleam-js') {
    connectGleamHost(contents, request, key, workingDirectory, environment);
    return;
  }
  if (runsIn === 'gleam-beam') {
    connectGleamBeamHost(contents, request, key, workingDirectory, environment, beamLaunch);
    return;
  }
  const packageStoreDirectory = packageStorePath();
  mkdirSync(packageStoreDirectory, { recursive: true });
  const host = utilityProcess.fork(engineHostPath, [], { cwd: workingDirectory, serviceName: 'iskorka-engine-js', ...engineHostEnvironment() });
  const engineHost: EngineHost = { process: host };
  if (runsIn !== 'node') {
    pageCount += 1;
    engineHost.page = createRunnerPage(`${draftId}-${pageCount}`, {
      preloadPath: RUNNER_PRELOAD_PATH,
      filesDirectory: RUNNER_FILES_DIRECTORY,
      depsDirectory: browserDepsDirectory(),
      nodeIntegration: runsIn === 'browser-node',
    });
    servePage(host, engineHost.page);
    placePage(contents, key, engineHost.page);
  }
  hosts.set(key, engineHost);
  host.once('exit', () => {
    if (hosts.get(key) !== engineHost) return;
    hosts.delete(key);
    engineHost.page?.destroy();
  });

  environment.then((variables) => {
    // Replaced or disconnected while the variables loaded.
    if (hosts.get(key) !== engineHost || contents.isDestroyed()) return;
    const settings: EngineHostSettings = {
      runsIn,
      workingDirectory,
      packageStoreDirectory,
      browserDepsDirectory: browserDepsDirectory(),
      runWorkerPath,
      environment: variables,
    };
    const { port1, port2 } = new MessageChannelMain();
    const message: EngineHostMessage = { type: 'settings', settings };
    host.postMessage(message, [port1]);
    // The request id lets the renderer hand the port to the request it answers.
    contents.postMessage(ENGINE_PORT_CHANNEL, request, [port2]);
  }).catch(reportConnectFailure);
}

// The host of an Elixir tab starts the BEAM runner itself; it gets the
// command once the runner is built (the first Elixir tab may wait for that).
function connectBeamHost(
  contents: WebContents,
  request: EnginePortAnswer,
  key: string,
  workingDirectory: string,
  environment: Promise<Record<string, string>>,
  beamLaunch: () => Promise<BeamLaunchAnswer>,
): void {
  const host = utilityProcess.fork(beamHostPath, [], { cwd: workingDirectory, serviceName: 'iskorka-engine-beam' });
  const engineHost: EngineHost = { process: host };
  hosts.set(key, engineHost);
  host.once('exit', () => {
    if (hosts.get(key) === engineHost) hosts.delete(key);
  });
  Promise.all([environment, beamLaunch()]).then(([variables, { launch, unavailable }]) => {
    if (hosts.get(key) !== engineHost || contents.isDestroyed()) return;
    const settings: BeamHostSettings = { launch, ...(unavailable ? { unavailable } : {}), workingDirectory, environment: variables };
    const { port1, port2 } = new MessageChannelMain();
    const message: EngineHostMessage = { type: 'beam-settings', settings };
    host.postMessage(message, [port1]);
    contents.postMessage(ENGINE_PORT_CHANNEL, request, [port2]);
  }).catch(reportConnectFailure);
}

// The host of a Gleam tab gets a port to the app's one compiler beside the
// renderer's; the compiler starts with the first such host and stops after
// the last.
function connectGleamHost(contents: WebContents, request: EnginePortAnswer, key: string, workingDirectory: string, environment: Promise<Record<string, string>>): void {
  const host = utilityProcess.fork(gleamHostPath, [], { cwd: workingDirectory, serviceName: 'iskorka-engine-gleam' });
  const engineHost: EngineHost = { process: host };
  hosts.set(key, engineHost);
  gleamHosts.add(host);
  const compilerPort = gleamCompilerPort();
  host.once('exit', () => {
    gleamHosts.delete(host);
    releaseGleamCompiler();
    if (hosts.get(key) === engineHost) hosts.delete(key);
  });
  environment.then((variables) => {
    if (hosts.get(key) !== engineHost || contents.isDestroyed()) return;
    const packageStoreDirectory = packageStorePath();
    const settings: GleamHostSettings = {
      vendorRoot: gleamVendorRoot(),
      runWorkerPath: gleamRunWorkerPath,
      workingDirectory,
      packageStoreDirectory,
      gleamPackagesDirectory: gleamJavascriptBuild(gleamPackagesRoot()),
      environment: variables,
    };
    const { port1, port2 } = new MessageChannelMain();
    const message: EngineHostMessage = { type: 'gleam-settings', settings };
    host.postMessage(message, [port1, compilerPort]);
    contents.postMessage(ENGINE_PORT_CHANNEL, request, [port2]);
  }).catch(reportConnectFailure);
}

// The host of a Gleam tab on the BEAM gets both: the compiler's port, and the
// runner's command once it is built.
function connectGleamBeamHost(
  contents: WebContents,
  request: EnginePortAnswer,
  key: string,
  workingDirectory: string,
  environment: Promise<Record<string, string>>,
  beamLaunch: () => Promise<BeamLaunchAnswer>,
): void {
  const host = utilityProcess.fork(gleamBeamHostPath, [], { cwd: workingDirectory, serviceName: 'iskorka-engine-gleam-beam' });
  const engineHost: EngineHost = { process: host };
  hosts.set(key, engineHost);
  gleamHosts.add(host);
  const compilerPort = gleamCompilerPort();
  host.once('exit', () => {
    gleamHosts.delete(host);
    releaseGleamCompiler();
    if (hosts.get(key) === engineHost) hosts.delete(key);
  });
  Promise.all([environment, beamLaunch()]).then(([variables, { launch, unavailable }]) => {
    if (hosts.get(key) !== engineHost || contents.isDestroyed()) return;
    const settings: GleamBeamHostSettings = {
      launch,
      ...(unavailable ? { unavailable } : {}),
      workingDirectory,
      environment: variables,
      vendorRoot: gleamVendorRoot(),
      gleamPackagesRoot: gleamPackagesRoot(),
    };
    const { port1, port2 } = new MessageChannelMain();
    const message: EngineHostMessage = { type: 'gleam-beam-settings', settings };
    host.postMessage(message, [port1, compilerPort]);
    contents.postMessage(ENGINE_PORT_CHANNEL, request, [port2]);
  }).catch(reportConnectFailure);
}

/** Sends changed environment variables to every engine host; each tab's next run sees them. */
export function broadcastEnvironment(variables: Record<string, string>): void {
  const message: EngineHostMessage = { type: 'environment', variables };
  for (const host of hosts.values()) host.process.postMessage(message);
}

/** The web view panel of a draft moved, resized, appeared or went away (null). */
export function placeRunnerPage(contents: WebContents, draftId: string, bounds: ViewBounds | null): void {
  const key = hostKey(contents, draftId);
  pagePlaces.set(key, bounds);
  const page = hosts.get(key)?.page;
  if (page) placePage(contents, key, page);
}

export function disconnectEngineHost(contents: WebContents, draftId: string): void {
  const key = hostKey(contents, draftId);
  const host = hosts.get(key);
  if (host) killHost(host);
  hosts.delete(key);
}

export function killAllEngineHosts(): void {
  for (const host of hosts.values()) killHost(host);
  hosts.clear();
}
