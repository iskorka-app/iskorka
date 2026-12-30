import { BrowserWindow, MessageChannelMain, app, utilityProcess } from 'electron';
import type { UtilityProcess, WebContents } from 'electron';
import { accessSync, constants, mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import type { CompileTarget } from '@iskorka/engine-gleam/compiler';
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
  CompilerRequest,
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
import type { EngineFailure, EnginePortAnswer, ViewBounds } from '../shared/ipc.ts';
import { unpackedEsbuildBinary } from './esbuild-binary.ts';
import { GLEAM_PACKAGES_DIRECTORY, gleamJavascriptBuild } from './gleam-packages.ts';
import { logMainError } from './main-errors.ts';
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

/** The language servers' projects, one for each target: beside the packages, whose relative paths they share (engine-gleam, editor-project.ts). */
export const gleamEditorRoots = (): Record<CompileTarget, string> => ({
  javascript: path.join(app.getPath('userData'), 'gleam-editor'),
  erlang: path.join(app.getPath('userData'), 'gleam-editor-beam'),
});

interface GleamCompilerProcess {
  process: UtilityProcess;
  /** The Gleam hosts with a port to it. */
  clients: Set<UtilityProcess>;
  /** Whether it has loaded: only one that has is started again when it dies. */
  ready: boolean;
}

/** The app's one Gleam compiler, while a Gleam tab has a host; it goes with the last one. */
let gleamCompiler: GleamCompilerProcess | undefined;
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

/** The hosts of Gleam tabs: if a compiler that worked dies, each gets a port to a new one. */
const gleamHosts = new Set<UtilityProcess>();
let lastGleamHostGone = (): void => undefined;

/** Calls `listener` whenever the last Gleam tab's host has ended: what serves only Gleam tabs may end too. */
export function onLastGleamHostGone(listener: () => void): void {
  lastGleamHostGone = listener;
}

function startGleamCompiler(): GleamCompilerProcess {
  const compilerProcess = utilityProcess.fork(gleamCompilerHostPath, [], { serviceName: 'iskorka-gleam-compiler' });
  const started: GleamCompilerProcess = { process: compilerProcess, clients: new Set(), ready: false };
  compilerProcess.on('message', (reply: GleamCompilerReply) => {
    if (reply.type === 'compiler-ready') started.ready = true;
  });
  // Released, it is gone on purpose. Died after it worked, the open Gleam tabs
  // move to a new one. Died before that, a new one would most likely die too,
  // and at once: the tabs' next runs ask for it (compiler-request).
  compilerProcess.once('exit', (code) => {
    if (gleamCompiler !== started) return;
    gleamCompiler = undefined;
    logMainError(new Error(`The Gleam compiler ended ${started.ready ? 'while it worked' : 'before it could work'} (code ${code})`), 'gleam:compiler');
    if (started.ready) for (const host of gleamHosts) sendGleamCompilerPort(host);
  });
  const settings: GleamCompilerMessage = { type: 'compiler-settings', vendorRoot: gleamVendorRoot(), packagesRoot: gleamPackagesRoot() };
  compilerProcess.postMessage(settings);
  return started;
}

/** A port for a Gleam tab's host to the app's compiler, which starts if none runs. */
function gleamCompilerPort(host: UtilityProcess): Electron.MessagePortMain {
  gleamCompiler ??= startGleamCompiler();
  const { port1, port2 } = new MessageChannelMain();
  const connect: GleamCompilerMessage = { type: 'compiler-connect' };
  gleamCompiler.process.postMessage(connect, [port1]);
  gleamCompiler.clients.add(host);
  return port2;
}

/** Sends a running host a port to the compiler, or none when there is no starting one: its run then says so. */
function sendGleamCompilerPort(host: UtilityProcess): void {
  if (host.pid === undefined) return;
  const message: EngineHostMessage = { type: 'compiler-port' };
  let ports: Electron.MessagePortMain[] = [];
  try {
    ports = [gleamCompilerPort(host)];
  } catch (error) {
    logMainError(new Error('The Gleam compiler did not start', { cause: error }), 'gleam:compiler');
  }
  host.postMessage(message, ports);
}

function releaseGleamCompiler(host: UtilityProcess): void {
  if (gleamCompiler?.clients.delete(host) && gleamCompiler.clients.size === 0) stopGleamCompiler();
}

/** Ends the compiler on purpose: off the variable first, so its end is no failure. */
function stopGleamCompiler(): void {
  if (!gleamCompiler) return;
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

interface EngineHost {
  process: UtilityProcess;
  /** The draft's page, for a Browser host. */
  page?: RunnerPage;
  /** What it holds besides its process, let go once that ends. */
  onExit: Array<() => void>;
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

/** The draft's side of a connect, and what is asked for only once its host needs it. */
export interface EngineConnectOptions {
  runsIn: HostEnvironment | 'beam' | 'gleam-js' | 'gleam-beam';
  /** The draft's own folder, or one the user chose. */
  workingDirectory: () => string;
  environment: () => Promise<Record<string, string>>;
  beamLaunch: () => Promise<BeamLaunchAnswer>;
}

/** One connect request while its host starts. */
interface Connect {
  contents: WebContents;
  request: EnginePortAnswer;
  key: string;
  workingDirectory: string;
  environment: () => Promise<Record<string, string>>;
}

/** What a host is sent once its settings are known; the renderer's port goes first. */
interface HostSettingsMessage {
  message: EngineHostMessage;
  ports?: Electron.MessagePortMain[];
}

const firstLineOf = (error: unknown): string => (error instanceof Error ? error.message : String(error)).split('\n', 1)[0]?.replace(/\.$/, '') ?? '';

/**
 * Why a host's process ended by itself. A working folder it cannot enter is
 * the one cause the user can see and mend; whether such a process counts as
 * spawned depends on the system.
 */
function exitReason(workingDirectory: string, exitCode: number): string {
  try {
    accessSync(workingDirectory, constants.X_OK);
  } catch {
    return `the working folder ${workingDirectory} cannot be opened`;
  }
  return `its process ended (code ${exitCode})`;
}

/** Tells the draft's tab that it has no engine; its next run asks for another. The log gets the cause. */
function answerFailure(contents: WebContents, request: EnginePortAnswer, failure: EngineFailure, cause: Error): void {
  logMainError(cause, 'engine:connect');
  if (contents.isDestroyed()) return;
  const answer: EnginePortAnswer = { ...request, failure };
  contents.postMessage(ENGINE_PORT_CHANNEL, answer);
}

// Starts a fresh engine host for one draft and wires a MessagePort between it
// and the renderer; main is not on the path of run traffic. The host runs in
// the draft's working directory. A reconnect replaces the previous host. The
// host gets its settings once the environment variables are loaded, so its
// first run already has them. A host that fails, before that or later, is
// answered to the request it served; one that was replaced or disconnected is
// not a failure.
export function connectEngineHost(contents: WebContents, request: EnginePortAnswer, options: EngineConnectOptions): void {
  const { draftId } = request;
  const key = hostKey(contents, draftId);
  disconnectEngineHost(contents, draftId);
  if (!trackedContents.has(contents.id)) {
    trackedContents.add(contents.id);
    contents.once('destroyed', () => {
      killHostsOf(contents.id);
      trackedContents.delete(contents.id);
    });
  }
  try {
    startHost({ contents, request, key, workingDirectory: options.workingDirectory(), environment: options.environment }, options);
  } catch (error) {
    // A host already started is of no use without the rest.
    disconnectEngineHost(contents, draftId);
    answerFailure(contents, request, { reason: firstLineOf(error) }, new Error('The engine of a tab did not start', { cause: error }));
  }
}

function startHost(connect: Connect, { runsIn, beamLaunch }: EngineConnectOptions): void {
  if (runsIn === 'beam') connectBeamHost(connect, beamLaunch);
  else if (runsIn === 'gleam-js') connectGleamHost(connect);
  else if (runsIn === 'gleam-beam') connectGleamBeamHost(connect, beamLaunch);
  else connectJsHost(connect, runsIn);
}

/** Starts the process of a draft's host; its end, unless main ended it, is a failure the tab hears of. */
function forkHost({ contents, request, key, workingDirectory }: Connect, modulePath: string, serviceName: string, env: { env?: NodeJS.ProcessEnv } = {}): EngineHost {
  const host = utilityProcess.fork(modulePath, [], { cwd: workingDirectory, serviceName, ...env });
  const engineHost: EngineHost = { process: host, onExit: [] };
  hosts.set(key, engineHost);
  host.once('exit', (code) => {
    for (const release of engineHost.onExit) release();
    if (hosts.get(key) !== engineHost) return;
    hosts.delete(key);
    engineHost.page?.destroy();
    const reason = exitReason(workingDirectory, code);
    answerFailure(contents, request, { reason }, new Error(`The engine process ${serviceName} of a tab ended: ${reason}`));
  });
  return engineHost;
}

/** Hands the host its settings and both ends of its port to the renderer, once the settings are there. */
function sendSettings({ contents, request, key }: Connect, engineHost: EngineHost, settings: Promise<HostSettingsMessage>): void {
  // Replaced, disconnected or dead while its settings were made.
  const isGone = (): boolean => hosts.get(key) !== engineHost || contents.isDestroyed();
  settings
    .then(({ message, ports = [] }) => {
      if (isGone()) return;
      const { port1, port2 } = new MessageChannelMain();
      engineHost.process.postMessage(message, [port1, ...ports]);
      // The request id lets the renderer hand the port to the request it answers.
      contents.postMessage(ENGINE_PORT_CHANNEL, request, [port2]);
    })
    .catch((error: unknown) => {
      if (isGone()) return;
      // Deleted first: its end is then no second failure.
      hosts.delete(key);
      killHost(engineHost);
      answerFailure(contents, request, { reason: firstLineOf(error) }, new Error('The engine of a tab did not get its settings', { cause: error }));
    });
}

function connectJsHost(connect: Connect, runsIn: HostEnvironment): void {
  const { contents, request, key, workingDirectory, environment } = connect;
  const packageStoreDirectory = packageStorePath();
  mkdirSync(packageStoreDirectory, { recursive: true });
  const engineHost = forkHost(connect, engineHostPath, 'iskorka-engine-js', engineHostEnvironment());
  if (runsIn !== 'node') {
    pageCount += 1;
    engineHost.page = createRunnerPage(`${request.draftId}-${pageCount}`, {
      preloadPath: RUNNER_PRELOAD_PATH,
      filesDirectory: RUNNER_FILES_DIRECTORY,
      depsDirectory: browserDepsDirectory(),
      nodeIntegration: runsIn === 'browser-node',
    });
    servePage(engineHost.process, engineHost.page);
    placePage(contents, key, engineHost.page);
  }
  const settingsOf = (variables: Record<string, string>): EngineHostSettings => ({
    runsIn,
    workingDirectory,
    packageStoreDirectory,
    browserDepsDirectory: browserDepsDirectory(),
    runWorkerPath,
    environment: variables,
  });
  sendSettings(connect, engineHost, environment().then((variables) => ({ message: { type: 'settings', settings: settingsOf(variables) } })));
}

// The host of an Elixir tab starts the BEAM runner itself; it gets the
// command once the runner is built (the first Elixir tab may wait for that).
function connectBeamHost(connect: Connect, beamLaunch: () => Promise<BeamLaunchAnswer>): void {
  const { workingDirectory, environment } = connect;
  const engineHost = forkHost(connect, beamHostPath, 'iskorka-engine-beam');
  const settingsOf = (variables: Record<string, string>, { launch, unavailable }: BeamLaunchAnswer): BeamHostSettings => ({
    launch,
    ...(unavailable ? { unavailable } : {}),
    workingDirectory,
    environment: variables,
  });
  sendSettings(
    connect,
    engineHost,
    Promise.all([environment(), beamLaunch()]).then(([variables, answer]) => ({ message: { type: 'beam-settings', settings: settingsOf(variables, answer) } })),
  );
}

/** A Gleam host's port to the app's one compiler, which starts with the first such host and stops after the last. */
function attachGleamCompiler({ process: host, onExit }: EngineHost): Electron.MessagePortMain {
  gleamHosts.add(host);
  onExit.push(() => {
    gleamHosts.delete(host);
    releaseGleamCompiler(host);
    if (gleamHosts.size === 0) lastGleamHostGone();
  });
  host.on('message', (request: CompilerRequest) => {
    if (request.type === 'compiler-request') sendGleamCompilerPort(host);
  });
  return gleamCompilerPort(host);
}

function connectGleamHost(connect: Connect): void {
  const { workingDirectory, environment } = connect;
  const engineHost = forkHost(connect, gleamHostPath, 'iskorka-engine-gleam');
  const compilerPort = attachGleamCompiler(engineHost);
  const settingsOf = (variables: Record<string, string>): GleamHostSettings => ({
    vendorRoot: gleamVendorRoot(),
    runWorkerPath: gleamRunWorkerPath,
    workingDirectory,
    packageStoreDirectory: packageStorePath(),
    gleamPackagesDirectory: gleamJavascriptBuild(gleamPackagesRoot()),
    environment: variables,
  });
  sendSettings(connect, engineHost, environment().then((variables) => ({ message: { type: 'gleam-settings', settings: settingsOf(variables) }, ports: [compilerPort] })));
}

// The host of a Gleam tab on the BEAM gets both: the compiler's port, and the
// runner's command once it is built.
function connectGleamBeamHost(connect: Connect, beamLaunch: () => Promise<BeamLaunchAnswer>): void {
  const { workingDirectory, environment } = connect;
  const engineHost = forkHost(connect, gleamBeamHostPath, 'iskorka-engine-gleam-beam');
  const compilerPort = attachGleamCompiler(engineHost);
  const settingsOf = (variables: Record<string, string>, { launch, unavailable }: BeamLaunchAnswer): GleamBeamHostSettings => ({
    launch,
    ...(unavailable ? { unavailable } : {}),
    workingDirectory,
    environment: variables,
    vendorRoot: gleamVendorRoot(),
    gleamPackagesRoot: gleamPackagesRoot(),
  });
  sendSettings(
    connect,
    engineHost,
    Promise.all([environment(), beamLaunch()]).then(([variables, answer]) => ({
      message: { type: 'gleam-beam-settings', settings: settingsOf(variables, answer) },
      ports: [compilerPort],
    })),
  );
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
  hosts.delete(key);
  if (host) killHost(host);
}

export function killAllEngineHosts(): void {
  for (const host of hosts.values()) killHost(host);
  hosts.clear();
  // Not left to the hosts' ends: at a quit the compiler may end before them.
  stopGleamCompiler();
}
