import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import type { GleamPackage, GleamPackagesProgress, GleamPackagesResult } from '../shared/gleam-packages.ts';
import { commandFor, runCommand } from './beam/toolchain.ts';

// The Hex packages of Gleam tabs: a Gleam project in the profile, whose
// dependencies are what the user installed. The app's native gleam does the
// work: `gleam add` writes the requirement as a person would get it,
// resolves and downloads; `gleam build` compiles, and compiler-wasm reads the
// cache it writes. A change that fails puts gleam.toml and manifest.toml back
// as they were and answers with gleam's own text. On quit `stop()` kills the
// gleam at work and puts the files back; a build it cut short is done again
// by `recover()` on the next launch, which also moves the packages the app
// vendors to the versions of this app's compiler after an update.

/** The store's folder under the profile. */
export const GLEAM_PACKAGES_DIRECTORY = 'gleam-packages';
const PROJECT_NAME = 'iskorka_packages';
/** Resolving and downloading a package and its dependencies, then compiling them. */
const GLEAM_TIMEOUT_MS = 5 * 60_000;

export interface GleamPackageStoreOptions {
  root: string;
  /** The native gleam the app ships. */
  gleam: string;
  /** Packages the app vendors, at their vendored versions: installed packages build against those sources. */
  pinned: Readonly<Record<string, string>>;
  /** The app's environment variables, which gleam gets over the app's own (HTTPS_PROXY and the like). */
  environment: () => Promise<Record<string, string>>;
  /** Packages taken from a folder instead of Hex, by name: for tests, which cannot reach hex.pm (ISKORKA_GLEAM_LOCAL_PACKAGES). */
  localPackages?: Readonly<Record<string, string>>;
  /** The Erlang toolchain of Elixir tabs, when the app has one: a change then builds for Erlang too. */
  erlang?: () => Promise<ErlangToolchain | null>;
  /** Each step of a change or rebuild as it starts, and null once it is over. */
  onProgress?: (progress: GleamPackagesProgress | null) => void;
}

/** An install or removal, for its steps. */
type Doing = Pick<GleamPackagesProgress, 'action' | 'target'>;

/** What gleam needs to build for Erlang: erlc on the PATH of `env`; `key` names the toolchain. */
export interface ErlangToolchain {
  env: Readonly<Record<string, string>>;
  key: string;
  /** The toolchain's elixir, whose Mix gets rebar3 into MIX_HOME of `env` for packages that build with it. */
  elixir?: string;
}

/** A terminal's colour and style codes, which gleam's text should not carry into the panel. */
// oxlint-disable-next-line no-control-regex -- the escape character is what is matched
const ANSI_ESCAPE = /\u001b\[[0-9;]*m/g;

/** What gleam says when a request to Hex did not get through; it names the request, not why. */
const UNREACHABLE = /error sending\s+request for url/;
const UNREACHABLE_HINT = 'Could not reach Hex. Check the network, or set HTTPS_PROXY in the Environment variables panel.';

/** Beside the Erlang build: the toolchain and the manifest it was built with. */
const ERLANG_STAMP = 'iskorka-toolchain.json';
/** Beside the JavaScript build: the manifest of the last build that finished. */
const JAVASCRIPT_STAMP = 'iskorka-build.json';
const STOPPED = 'Stopped: the app is quitting.';
/** Starting a VM, and the first time downloading rebar3 from builds.hex.pm. */
const REBAR3_TIMEOUT_MS = 2 * 60_000;
/** Has Mix install its rebar3 unless it has, and print where it is; a file, so no code passes through cmd on Windows. */
const REBAR3_SCRIPT = [
  'Mix.start()',
  'Mix.Task.run("local.rebar", ["--if-missing", "--force"])',
  'IO.puts("rebar3=" <> Mix.Rebar.local_rebar_path(:rebar3))',
  '',
].join('\n');
const REBAR3_LINE = /^rebar3=(.+)$/m;
/** gleam runs rebar3.cmd on Windows; Mix's rebar3 is an escript only. */
const REBAR3_CMD = '@echo off\r\nescript.exe "%~dp0rebar3" %*\r\n';
/** A manifest line of a package built by rebar3 rather than gleam: `build_tools = ["rebar3"]`, or mix and rebar3. */
const REBAR3_PACKAGE = /build_tools\s*=\s*\[(?![^\]]*"gleam")[^\]]*"rebar3?"/;
const REBUILD: Doing = { action: 'rebuild', target: null };

/** The JavaScript gleam builds in a store for its packages, which Gleam tabs import. */
export const gleamJavascriptBuild = (root: string): string => path.join(root, 'build', 'dev', 'javascript');

/** One line of manifest.toml's `packages`: `{ name = "a", version = "1.0.0", … },`. */
const MANIFEST_PACKAGE = /^\s*\{\s*name\s*=\s*"([^"]+)",\s*version\s*=\s*"([^"]+)"/;
/** A dependency line of gleam.toml: `lustre = ">= 5.8.0 and < 6.0.0"`, or a table. */
const DEPENDENCY = /^\s*([a-z][a-z0-9_]*)\s*=\s*(.+?)\s*$/;

const readIfThere = (file: string): string | null => (existsSync(file) ? readFileSync(file, 'utf8') : null);
/** A requirement of exactly one version, as the app pins the packages it vendors. */
const EXACT_VERSION = /^\d+\.\d+\.\d+$/;

/** gleam.toml with each of `entries` as a dependency, in place of the line it had. */
function withDependencies(toml: string, entries: ReadonlyArray<readonly [string, string]>): string {
  const names = new Set(entries.map(([name]) => name));
  const lines: string[] = [];
  let inSection = false;
  for (const line of toml.split('\n')) {
    if (/^\s*\[/.test(line)) inSection = /^\s*\[dependencies\]\s*$/.test(line);
    else if (inSection && names.has(DEPENDENCY.exec(line)?.[1] ?? '')) continue;
    lines.push(line);
    if (/^\s*\[dependencies\]\s*$/.test(line)) lines.push(...entries.map(([name, requirement]) => `${name} = ${requirement}`));
  }
  return lines.join('\n');
}

/** The `[dependencies]` of a gleam.toml, by name, as written. */
function dependencies(toml: string): Map<string, string> {
  const found = new Map<string, string>();
  let inSection = false;
  for (const line of toml.split('\n')) {
    if (/^\s*\[/.test(line)) inSection = /^\s*\[dependencies\]\s*$/.test(line);
    else if (inSection) {
      const match = DEPENDENCY.exec(line);
      if (match?.[1] && match[2]) found.set(match[1], match[2].replace(/^"(.*)"$/, '$1'));
    }
  }
  return found;
}

export class GleamPackageStore {
  readonly #options: GleamPackageStoreOptions;
  /** Changes run one at a time: each reads and writes the same two files. */
  #queue: Promise<unknown> = Promise.resolve();
  /** Kills the gleam at work on `stop()`. */
  readonly #abort = new AbortController();
  /** The two files as they were before the change at work, which `stop()` puts back. */
  #restore: (() => void) | null = null;
  /** Why `recover()` left the store as it was, until a change succeeds. */
  #problem: string | null = null;

  constructor(options: GleamPackageStoreOptions) {
    this.#options = options;
  }

  get root(): string {
    return this.#options.root;
  }

  get javascriptBuild(): string {
    return gleamJavascriptBuild(this.#options.root);
  }

  list(): Promise<GleamPackagesResult> {
    return this.#enqueue(async () => ({ ok: true, installed: this.#installed(), ...(this.#problem === null ? {} : { problem: { code: 'EGLEAM', message: this.#problem } }) }));
  }

  install(specs: readonly string[]): Promise<GleamPackagesResult> {
    const pinned = specs.map((spec) => spec.split('@')[0] ?? spec).filter((name) => name in this.#options.pinned);
    if (pinned.length > 0) return Promise.resolve(this.#comesWithTheApp(pinned));
    const local = this.#options.localPackages ?? {};
    const folders = specs.map((spec) => [spec, local[spec]] as const);
    const doing: Doing = { action: 'install', target: specs.join(', ') };
    if (folders.every(([, folder]) => folder !== undefined)) {
      // A TOML basic string reads as JSON writes it: a Windows path's backslashes escaped.
      return this.#enqueue(() => this.#change({ dependencies: folders.map(([name, folder]) => [name, `{ path = ${JSON.stringify(folder)} }`]) }, doing));
    }
    return this.#enqueue(() => this.#change({ gleam: ['add', ...specs] }, doing));
  }

  remove(names: readonly string[]): Promise<GleamPackagesResult> {
    const pinned = names.filter((name) => name in this.#options.pinned);
    if (pinned.length > 0) return Promise.resolve(this.#comesWithTheApp(pinned));
    return this.#enqueue(() => this.#change({ gleam: ['remove', ...names] }, { action: 'remove', target: names.join(', ') }));
  }

  /**
   * Kills the gleam at work and puts gleam.toml and manifest.toml back at
   * once, since the app may be gone before gleam has exited; changes after
   * it fail. For quitting the app.
   */
  stop(): void {
    this.#abort.abort();
    this.#restore?.();
  }

  /**
   * For a launch: moves the packages the app vendors to its versions, which
   * an app update may have changed, and builds again when the last build did
   * not finish (the app quit during it), since Gleam tabs would not find the
   * modules of a package half compiled. A failure leaves the store as it was
   * and is the `problem` of the list. `rebuilt` says whether the packages
   * changed for the compiler.
   */
  recover(): Promise<{ rebuilt: boolean; failure?: string }> {
    return this.#queued(async () => {
      const toml = readIfThere(path.join(this.#options.root, 'gleam.toml'));
      const manifest = readIfThere(path.join(this.#options.root, 'manifest.toml'));
      if (toml === null || manifest === null || this.#abort.signal.aborted) return { rebuilt: false };
      const pins = this.#stalePins(toml);
      if (pins.length === 0 && readIfThere(this.#javascriptStamp()) === this.#stampOf(null, manifest)) return { rebuilt: false };
      const result = await this.#enqueued(() => this.#change({ dependencies: [] }, REBUILD));
      if (result.ok) return { rebuilt: true };
      const moving = pins.map(([name, version]) => `${name} ${version.replaceAll('"', '')}`).join(', ');
      this.#problem = pins.length > 0 ? `Could not move the packages to ${moving}, which the app comes with; they stay as they were.\n\n${result.error.message}` : `Could not finish building the packages, which the app quit during.\n\n${result.error.message}`;
      return { rebuilt: false, failure: result.error.message };
    });
  }

  /** Pins of gleam.toml at another version than the app vendors, with the vendored one; a package from a folder is left alone. */
  #stalePins(toml: string): Array<[string, string]> {
    const written = dependencies(toml);
    return Object.entries(this.#options.pinned)
      .filter(([name, version]) => {
        const requirement = written.get(name);
        return requirement !== undefined && EXACT_VERSION.test(requirement) && requirement !== version;
      })
      .map(([name, version]) => [name, `"${version}"`]);
  }

  /**
   * Builds for Erlang with `toolchain` unless the build is of this toolchain
   * and these packages already: a Gleam tab on the BEAM asks before it starts,
   * so packages installed without a toolchain, or before another one, work
   * there too. `built` says whether the packages changed for the compiler.
   */
  ensureErlang(toolchain: ErlangToolchain): Promise<{ built: boolean; failure?: string }> {
    return this.#queued(async () => {
      const manifest = readIfThere(path.join(this.#options.root, 'manifest.toml'));
      if (manifest === null || readIfThere(this.#erlangStamp()) === this.#stampOf(toolchain, manifest)) return { built: false };
      const failure = await this.#buildErlang(toolchain, { ...process.env, ...(await this.#options.environment()) }, REBUILD);
      this.#options.onProgress?.(null);
      return failure === undefined ? { built: true } : { built: false, failure };
    });
  }

  #erlangStamp(): string {
    return path.join(this.#options.root, 'build', 'dev', 'erlang', ERLANG_STAMP);
  }

  #javascriptStamp(): string {
    return path.join(this.javascriptBuild, JAVASCRIPT_STAMP);
  }

  /** What a stamp holds: the manifest's hash, and the toolchain of an Erlang build. */
  #stampOf(toolchain: ErlangToolchain | null, manifest: string): string {
    const hash = createHash('sha256').update(manifest).digest('hex');
    return JSON.stringify(toolchain ? { toolchain: toolchain.key, manifest: hash } : { manifest: hash });
  }

  #manifest(): string {
    return readIfThere(path.join(this.#options.root, 'manifest.toml')) ?? '';
  }

  /** `gleam build --target javascript`, stamped once it finished; gleam's text of what went wrong, if it did. */
  async #buildJavascript(env: NodeJS.ProcessEnv, doing: Doing): Promise<string | undefined> {
    this.#options.onProgress?.({ ...doing, step: 'javascript' });
    const failure = await this.#gleam(['build', '--target', 'javascript'], env);
    if (failure === undefined) writeFileSync(this.#javascriptStamp(), this.#stampOf(null, this.#manifest()));
    return failure;
  }

  /** `gleam build --target erlang` with the toolchain's PATH; gleam's text of what went wrong, if it did. */
  async #buildErlang(toolchain: ErlangToolchain, env: NodeJS.ProcessEnv, doing: Doing): Promise<string | undefined> {
    let buildEnv: NodeJS.ProcessEnv = { ...env, ...toolchain.env };
    if (toolchain.elixir !== undefined && REBAR3_PACKAGE.test(this.#manifest())) {
      this.#options.onProgress?.({ ...doing, step: 'rebar3' });
      const rebar3 = await this.#rebar3(toolchain.elixir, buildEnv);
      if ('failure' in rebar3) return rebar3.failure;
      buildEnv = { ...buildEnv, PATH: [rebar3.folder, buildEnv.PATH].filter(Boolean).join(path.delimiter) };
    }
    this.#options.onProgress?.({ ...doing, step: 'erlang' });
    const failure = await this.#gleam(['build', '--target', 'erlang'], buildEnv);
    if (failure === undefined) writeFileSync(this.#erlangStamp(), this.#stampOf(toolchain, this.#manifest()));
    return failure;
  }

  #comesWithTheApp(names: string[]): GleamPackagesResult {
    return { ok: false, error: { code: 'EINVALIDSPEC', message: `${names.join(', ')} ${names.length === 1 ? 'comes' : 'come'} with the app.` } };
  }

  #enqueue(task: () => Promise<GleamPackagesResult>): Promise<GleamPackagesResult> {
    return this.#queued(() => this.#enqueued(task));
  }

  /** `task`, already in the queue. A store that cannot be written (a full disk, no permission) answers as gleam would: with the reason. */
  #enqueued(task: () => Promise<GleamPackagesResult>): Promise<GleamPackagesResult> {
    return task().catch((error: unknown) => ({ ok: false, error: { code: 'EGLEAM', message: error instanceof Error ? error.message : String(error) } }));
  }

  /** Runs `task` after every change before it: each reads and writes the same files. */
  #queued<T>(task: () => Promise<T>): Promise<T> {
    const result = this.#queue.then(task, task);
    this.#queue = result.catch(() => undefined);
    return result;
  }

  /** Runs `gleam <args>`, or writes dependencies into gleam.toml, then builds; puts both files back on a failure. */
  async #change(change: { gleam: string[] } | { dependencies: Array<[string, string]> }, doing: Doing): Promise<GleamPackagesResult> {
    if (this.#abort.signal.aborted) return { ok: false, error: { code: 'EGLEAM', message: STOPPED } };
    this.#ensureProject();
    const files = ['gleam.toml', 'manifest.toml'].map((name) => path.join(this.#options.root, name));
    const before = files.map(readIfThere);
    this.#restore = () =>
      files.forEach((file, index) => {
        const text = before[index];
        if (text === null || text === undefined) rmSync(file, { force: true });
        else writeFileSync(file, text);
      });
    try {
      const failure = await this.#changeAndBuild(change, before[0] ?? '', doing);
      if (failure !== undefined) {
        this.#restore();
        return { ok: false, error: { code: 'EGLEAM', message: failure } };
      }
      this.#problem = null;
      return { ok: true, installed: this.#installed() };
    } finally {
      this.#restore = null;
      this.#options.onProgress?.(null);
    }
  }

  /** The steps of a change, the vendored packages moved to the app's versions first; gleam's text of the one that failed. */
  async #changeAndBuild(change: { gleam: string[] } | { dependencies: Array<[string, string]> }, toml: string, doing: Doing): Promise<string | undefined> {
    const env = { ...process.env, ...(await this.#options.environment()) };
    const pins = this.#stalePins(toml);
    const written = [...pins, ...('dependencies' in change ? change.dependencies : [])];
    if (written.length > 0) writeFileSync(path.join(this.#options.root, 'gleam.toml'), withDependencies(toml, written));
    // manifest.toml still locks the old versions: only an update moves them.
    if (pins.length > 0) {
      this.#options.onProgress?.({ ...doing, step: 'resolve' });
      const failure = await this.#gleam(['update', ...pins.map(([name]) => name)], env);
      if (failure !== undefined) return failure;
    }
    if ('gleam' in change) {
      this.#options.onProgress?.({ ...doing, step: 'resolve' });
      const failure = await this.#gleam(change.gleam, env);
      if (failure !== undefined) return failure;
    }
    const failure = await this.#buildJavascript(env, doing);
    if (failure !== undefined) return failure;
    const toolchain = await this.#options.erlang?.();
    return toolchain ? this.#buildErlang(toolchain, env, doing) : undefined;
  }

  /**
   * The folder of the rebar3 that Mix installs into MIX_HOME for Mix.install,
   * installed now if it is not yet: gleam builds Erlang packages with the
   * rebar3 on its PATH, which most machines lack.
   */
  async #rebar3(elixir: string, env: NodeJS.ProcessEnv): Promise<{ folder: string } | { failure: string }> {
    const script = path.join(this.#options.root, 'build', 'iskorka-rebar3.exs');
    mkdirSync(path.dirname(script), { recursive: true });
    writeFileSync(script, REBAR3_SCRIPT);
    const result = await runCommand(commandFor(elixir, [script]), { cwd: this.#options.root, env, timeoutMs: REBAR3_TIMEOUT_MS, signal: this.#abort.signal });
    if (this.#abort.signal.aborted) return { failure: STOPPED };
    const rebar3 = REBAR3_LINE.exec(result.stdout)?.[1]?.trim();
    if (result.code !== 0 || rebar3 === undefined || !existsSync(rebar3)) {
      const output = `${result.stdout}\n${result.stderr}`.replace(ANSI_ESCAPE, '').trim();
      return { failure: `Could not get rebar3, which Erlang packages build with.\n\n${output}\n\nMix downloads it from builds.hex.pm: check the network, or set HTTPS_PROXY in the Environment variables panel.` };
    }
    const folder = path.dirname(rebar3);
    if (process.platform === 'win32') writeFileSync(path.join(folder, 'rebar3.cmd'), REBAR3_CMD);
    return { folder };
  }

  /** gleam's text of what went wrong, as plain text; undefined when it succeeded. */
  async #gleam(args: string[], env: NodeJS.ProcessEnv): Promise<string | undefined> {
    // FORCE_COLOR (a terminal's, Playwright's) has gleam colour its text even into a pipe.
    const { FORCE_COLOR: _forced, ...plain } = env;
    if (this.#abort.signal.aborted) return STOPPED;
    const result = await runCommand(commandFor(this.#options.gleam, args), { cwd: this.#options.root, env: { ...plain, NO_COLOR: '1' }, timeoutMs: GLEAM_TIMEOUT_MS, signal: this.#abort.signal });
    if (this.#abort.signal.aborted) return STOPPED;
    if (result.code === 0) return undefined;
    const text = result.stderr.trim() || result.stdout.trim() || `gleam ${args[0]} stopped (exit code ${result.code ?? 'none'})`;
    const plainText = text.replace(ANSI_ESCAPE, '').replace(/\r\n/g, '\n');
    return UNREACHABLE.test(plainText) ? `${plainText}\n\n${UNREACHABLE_HINT}` : plainText;
  }

  /** The project as gleam wants it: gleam.toml with the pins, and a src/ of its own, empty. */
  #ensureProject(): void {
    mkdirSync(path.join(this.#options.root, 'src'), { recursive: true });
    const toml = path.join(this.#options.root, 'gleam.toml');
    if (existsSync(toml)) return;
    const pins = Object.entries(this.#options.pinned).map(([name, version]) => `${name} = "${version}"`);
    writeFileSync(
      toml,
      [
        "# The Hex packages of Iskorka's Gleam tabs: the app runs `gleam add` and",
        '# `gleam remove` here. The packages it vendors stay at their versions, the',
        '# ones its compiler has a cache of; a bare version pins exactly that one.',
        `name = "${PROJECT_NAME}"`,
        'version = "1.0.0"',
        '',
        '[dependencies]',
        ...pins,
        '',
      ].join('\n'),
    );
  }

  /** What the user installed, with the versions gleam chose. */
  #installed(): GleamPackage[] {
    const toml = readIfThere(path.join(this.#options.root, 'gleam.toml'));
    if (toml === null) return [];
    const versions = new Map<string, string>();
    for (const line of (readIfThere(path.join(this.#options.root, 'manifest.toml')) ?? '').split('\n')) {
      const match = MANIFEST_PACKAGE.exec(line);
      if (match?.[1] && match[2]) versions.set(match[1], match[2]);
    }
    return [...dependencies(toml)]
      .filter(([name]) => !(name in this.#options.pinned))
      .map(([name, requirement]) => ({ name, requirement, version: versions.get(name) ?? null }))
      .sort((left, right) => left.name.localeCompare(right.name));
  }
}
