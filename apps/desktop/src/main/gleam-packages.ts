import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import type { GleamPackage, GleamPackagesResult } from '../shared/gleam-packages.ts';
import { commandFor, runCommand } from './beam/toolchain.ts';

// The Hex packages of Gleam tabs: a Gleam project in the profile, whose
// dependencies are what the user installed. The app's native gleam does the
// work: `gleam add` writes the requirement as a person would get it,
// resolves and downloads; `gleam build` compiles, and compiler-wasm reads the
// cache it writes. A change that fails puts gleam.toml and manifest.toml back
// as they were and answers with gleam's own text.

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
}

/** The JavaScript gleam builds in a store for its packages, which Gleam tabs import. */
export const gleamJavascriptBuild = (root: string): string => path.join(root, 'build', 'dev', 'javascript');

/** One line of manifest.toml's `packages`: `{ name = "a", version = "1.0.0", … },`. */
const MANIFEST_PACKAGE = /^\s*\{\s*name\s*=\s*"([^"]+)",\s*version\s*=\s*"([^"]+)"/;
/** A dependency line of gleam.toml: `lustre = ">= 5.8.0 and < 6.0.0"`, or a table. */
const DEPENDENCY = /^\s*([a-z][a-z0-9_]*)\s*=\s*(.+?)\s*$/;

const readIfThere = (file: string): string | null => (existsSync(file) ? readFileSync(file, 'utf8') : null);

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
    return this.#enqueue(async () => ({ ok: true, installed: this.#installed() }));
  }

  install(specs: readonly string[]): Promise<GleamPackagesResult> {
    const pinned = specs.map((spec) => spec.split('@')[0] ?? spec).filter((name) => name in this.#options.pinned);
    if (pinned.length > 0) return Promise.resolve(this.#comesWithTheApp(pinned));
    return this.#enqueue(() => this.#change(['add', ...specs]));
  }

  remove(names: readonly string[]): Promise<GleamPackagesResult> {
    const pinned = names.filter((name) => name in this.#options.pinned);
    if (pinned.length > 0) return Promise.resolve(this.#comesWithTheApp(pinned));
    return this.#enqueue(() => this.#change(['remove', ...names]));
  }

  #comesWithTheApp(names: string[]): GleamPackagesResult {
    return { ok: false, error: { code: 'EINVALIDSPEC', message: `${names.join(', ')} ${names.length === 1 ? 'comes' : 'come'} with the app.` } };
  }

  #enqueue(task: () => Promise<GleamPackagesResult>): Promise<GleamPackagesResult> {
    // A store that cannot be written (a full disk, no permission) answers as gleam would: with the reason.
    const settled = (): Promise<GleamPackagesResult> =>
      task().catch((error: unknown) => ({ ok: false, error: { code: 'EGLEAM', message: error instanceof Error ? error.message : String(error) } }));
    const result = this.#queue.then(settled, settled);
    this.#queue = result;
    return result;
  }

  async #change(args: string[]): Promise<GleamPackagesResult> {
    this.#ensureProject();
    const files = ['gleam.toml', 'manifest.toml'].map((name) => path.join(this.#options.root, name));
    const before = files.map(readIfThere);
    const env = { ...process.env, ...(await this.#options.environment()) };
    const failure = (await this.#gleam(args, env)) ?? (await this.#gleam(['build', '--target', 'javascript'], env));
    if (failure !== undefined) {
      files.forEach((file, index) => {
        const text = before[index];
        if (text === null || text === undefined) rmSync(file, { force: true });
        else writeFileSync(file, text);
      });
      return { ok: false, error: { code: 'EGLEAM', message: failure } };
    }
    return { ok: true, installed: this.#installed() };
  }

  /** gleam's text of what went wrong; undefined when it succeeded. */
  async #gleam(args: string[], env: NodeJS.ProcessEnv): Promise<string | undefined> {
    const result = await runCommand(commandFor(this.#options.gleam, args), { cwd: this.#options.root, env, timeoutMs: GLEAM_TIMEOUT_MS });
    if (result.code === 0) return undefined;
    return (result.stderr.trim() || result.stdout.trim() || `gleam ${args[0]} stopped (exit code ${result.code ?? 'none'})`).replace(/\r\n/g, '\n');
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
