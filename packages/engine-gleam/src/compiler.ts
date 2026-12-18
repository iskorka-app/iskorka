import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { builtPackages } from './built-packages.ts';
import type { VendorLayout } from './vendor.ts';

// compiler-wasm with a warm project per target (JavaScript and Erlang): the
// packages' sources and the native compiler's cache of them are written once,
// and each request rewrites only the module `main`. Every tab's code compiles
// as that one module, so nothing of a previous request stays behind to break
// the next. The packages are the vendored libraries and, given a project the
// native gleam built, its packages too.

type GleamWasm = typeof import('../vendor/compiler/gleam_wasm.js');

export type CompileTarget = 'javascript' | 'erlang';

export type CompileResult =
  /** `code` is the module's JavaScript or Erlang. */
  | { ok: true; code: string; warnings: string[] }
  /** The compiler's report as it writes it, `┌─ /src/main.gleam:L:C` and all. */
  | { ok: false; error: string; warnings: string[] };

export interface GleamCompiler {
  compile(source: string, target?: CompileTarget): CompileResult;
  /** False when the JavaScript project's cache could not be read: each compile then rebuilds the stdlib (~45 ms instead of ~3). */
  readonly usesCache: boolean;
  /** The same for a target's project, which this sets up if no compile has yet. */
  usesCacheFor(target: CompileTarget): boolean;
  /** The compiler's report when the built packages would not load for a target, which then has the vendored libraries alone. */
  packagesFailure(target: CompileTarget): string | undefined;
  /** Reads the built packages again, after a build changed them. */
  reloadPackages(): void;
  dispose(): void;
}

export interface GleamCompilerOptions {
  /** A Gleam project `gleam build` built: its packages join each target's project. */
  packages?: string;
}

/** The name of the module every source compiles as; errors and `echo` say src/main.gleam. */
export const MODULE_NAME = 'main';
const WARM_UP_SOURCE = 'pub fn main() {\n  Nil\n}\n';

const filesUnder = (root: string): string[] =>
  readdirSync(root, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => path.relative(root, path.join(entry.parentPath, entry.name)).split(path.sep).join('/'))
    .sort();

/** compile_package throws the compiler's report as a string, not as an Error. */
const reportOf = (thrown: unknown): string => (typeof thrown === 'string' ? thrown : thrown instanceof Error ? thrown.message : String(thrown));

/** The native compiler's cache of a module; its other artefacts are no use to compiler-wasm. */
const CACHE_FILE = /\.cache(_meta)?$/;

/**
 * A package's files the project takes for a target: its modules and their FFI.
 * Hex packages also carry the Erlang gleam generated (gleam@list.erl…), which
 * would clash with the modules.
 */
const isPackageSource = (file: string, target: CompileTarget): boolean =>
  file.endsWith('.gleam') || (target === 'javascript' ? /\.m?js$/.test(file) : /\.(erl|hrl)$/.test(file) && !path.basename(file).includes('@'));

interface SourceFile {
  file: string;
  text: string;
}
interface CacheFile {
  file: string;
  bytes: Uint8Array;
}

const readSources = (root: string, keep: (file: string) => boolean = () => true): SourceFile[] =>
  filesUnder(root)
    .filter(keep)
    .map((file) => ({ file, text: readFileSync(path.join(root, file), 'utf8') }));
const readCache = (root: string): CacheFile[] =>
  filesUnder(root)
    .filter((file) => CACHE_FILE.test(file))
    .map((file) => ({ file, bytes: new Uint8Array(readFileSync(path.join(root, file))) }));

/** What a target's project was set up with. */
interface ProjectState {
  usesCache: boolean;
  packagesFailure?: string;
}

/** Each target's project: its sources and the native compiler's cache of them. */
const PROJECTS: Readonly<Record<CompileTarget, { id: number; sources: (vendor: VendorLayout) => string; cache: (vendor: VendorLayout) => string }>> = {
  javascript: { id: 1, sources: (vendor) => vendor.stdlibSources, cache: (vendor) => vendor.stdlibCache },
  // stdlib, gleam_erlang and gleam_otp: what a BEAM tab may import; a JS tab never sees the last two.
  erlang: { id: 2, sources: (vendor) => vendor.erlangSources, cache: (vendor) => vendor.erlangCache },
};

export async function loadGleamCompiler(vendor: VendorLayout, options: GleamCompilerOptions = {}): Promise<GleamCompiler> {
  const gleam: GleamWasm = await import(pathToFileURL(vendor.compilerModule).href);
  gleam.initSync({ module: readFileSync(vendor.compilerWasm) });
  gleam.initialise_panic_hook(false);

  const drainWarnings = (project: number): string[] => {
    const warnings: string[] = [];
    for (let warning = gleam.pop_warning(project); warning !== undefined; warning = gleam.pop_warning(project)) warnings.push(warning);
    return warnings;
  };

  const compileIn = (project: number, source: string, target: CompileTarget): CompileResult => {
    gleam.write_module(project, MODULE_NAME, source);
    try {
      gleam.compile_package(project, target);
    } catch (thrown) {
      return { ok: false, error: reportOf(thrown), warnings: drainWarnings(project) };
    }
    const code = target === 'javascript' ? gleam.read_compiled_javascript(project, MODULE_NAME) : gleam.read_compiled_erlang(project, MODULE_NAME);
    if (code === undefined) return { ok: false, error: `the compiler wrote no ${target} for the module`, warnings: drainWarnings(project) };
    return { ok: true, code, warnings: drainWarnings(project) };
  };

  /** How each target's project is set up. */
  const ready = new Map<CompileTarget, ProjectState>();

  /** The built packages' sources and cache for a target, or why they could not be read. */
  const readPackages = (target: CompileTarget): { sources: SourceFile[]; cache: CacheFile[] } | { failure: string } => {
    if (options.packages === undefined) return { sources: [], cache: [] };
    try {
      const packages = builtPackages(options.packages, target);
      return {
        sources: packages.flatMap((built) => readSources(built.sources, (file) => isPackageSource(file, target))),
        cache: packages.flatMap((built) => readCache(built.cache)),
      };
    } catch (error) {
      return { failure: reportOf(error) };
    }
  };

  // The first compile also has V8 compile the wasm's functions (~65 ms), so
  // it is paid when a project is set up rather than by a tab's run. A cache
  // another compiler wrote fails it with metadata::decode, and so may built
  // packages: then the project goes without the packages, and without any
  // cache if the vendored one fails too. Without their cache the packages
  // would be checked as the tab's own code, which most fail.
  const setUp = (target: CompileTarget): ProjectState => {
    const known = ready.get(target);
    if (known !== undefined) return known;
    const { id, sources, cache } = PROJECTS[target];
    const vendored = { sources: readSources(sources(vendor)), cache: readCache(cache(vendor)) };
    const packages = readPackages(target);
    const write = (withPackages: boolean, withCache: boolean): void => {
      gleam.reset_filesystem(id);
      const files = withPackages && 'sources' in packages ? [...vendored.sources, ...packages.sources] : vendored.sources;
      for (const { file, text } of files) {
        if (file.endsWith('.gleam')) gleam.write_module(id, file.replace(/\.gleam$/, ''), text);
        else gleam.write_file(id, `/src/${file}`, text);
      }
      if (!withCache) return;
      const cached = withPackages && 'cache' in packages ? [...vendored.cache, ...packages.cache] : vendored.cache;
      for (const { file, bytes } of cached) gleam.write_file_bytes(id, `/build/_gleam_artefacts/${file}`, bytes);
    };
    let packagesFailure = 'failure' in packages ? packages.failure : undefined;
    if ('sources' in packages && packages.sources.length > 0) {
      write(true, true);
      const warmUp = compileIn(id, WARM_UP_SOURCE, target);
      if (warmUp.ok) return remember(target, { usesCache: true });
      packagesFailure = warmUp.error;
    }
    const withFailure = packagesFailure === undefined ? {} : { packagesFailure };
    write(false, true);
    if (compileIn(id, WARM_UP_SOURCE, target).ok) return remember(target, { usesCache: true, ...withFailure });
    write(false, false);
    const warmUp = compileIn(id, WARM_UP_SOURCE, target);
    if (!warmUp.ok) throw new Error(`the Gleam compiler does not compile an empty module for ${target}: ${warmUp.error}`);
    return remember(target, { usesCache: false, ...withFailure });
  };
  const remember = (target: CompileTarget, state: ProjectState): ProjectState => {
    ready.set(target, state);
    return state;
  };

  // JavaScript at once, as every Gleam tab starts there; Erlang with the first BEAM tab's run.
  setUp('javascript');

  return {
    compile(source, target = 'javascript') {
      setUp(target);
      return compileIn(PROJECTS[target].id, source, target);
    },
    get usesCache() {
      return ready.get('javascript')?.usesCache === true;
    },
    usesCacheFor(target) {
      return setUp(target).usesCache;
    },
    packagesFailure(target) {
      return setUp(target).packagesFailure;
    },
    reloadPackages() {
      // A target not set up yet reads them when it is; JavaScript is set up again at once, as at the start.
      ready.clear();
      setUp('javascript');
    },
    dispose() {
      for (const target of ready.keys()) gleam.delete_project(PROJECTS[target].id);
      ready.clear();
    },
  };
}
