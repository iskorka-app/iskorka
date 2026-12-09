import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import type { VendorLayout } from './vendor.ts';

// compiler-wasm with a warm project per target (JavaScript and Erlang): the
// packages' sources and the native compiler's cache of them are written once,
// and each request rewrites only the module `main`. Every tab's code compiles
// as that one module, so nothing of a previous request stays behind to break
// the next.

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
  dispose(): void;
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

/** Each target's project: its sources and the native compiler's cache of them. */
const PROJECTS: Readonly<Record<CompileTarget, { id: number; sources: (vendor: VendorLayout) => string; cache: (vendor: VendorLayout) => string }>> = {
  javascript: { id: 1, sources: (vendor) => vendor.stdlibSources, cache: (vendor) => vendor.stdlibCache },
  // stdlib, gleam_erlang and gleam_otp: what a BEAM tab may import; a JS tab never sees the last two.
  erlang: { id: 2, sources: (vendor) => vendor.erlangSources, cache: (vendor) => vendor.erlangCache },
};

export async function loadGleamCompiler(vendor: VendorLayout): Promise<GleamCompiler> {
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

  /** Whether each target's project is set up, and with its cache. */
  const ready = new Map<CompileTarget, boolean>();

  // The first compile also has V8 compile the wasm's functions (~65 ms), so
  // it is paid when a project is set up rather than by a tab's run. A cache
  // another compiler wrote fails it with metadata::decode: then the project
  // goes without one.
  const setUp = (target: CompileTarget): boolean => {
    const known = ready.get(target);
    if (known !== undefined) return known;
    const { id, sources, cache } = PROJECTS[target];
    const files = filesUnder(sources(vendor)).map((file) => ({ file, text: readFileSync(path.join(sources(vendor), file), 'utf8') }));
    const cached = filesUnder(cache(vendor)).map((file) => ({ file, bytes: new Uint8Array(readFileSync(path.join(cache(vendor), file))) }));
    const write = (withCache: boolean): void => {
      gleam.reset_filesystem(id);
      for (const { file, text } of files) {
        if (file.endsWith('.gleam')) gleam.write_module(id, file.replace(/\.gleam$/, ''), text);
        else gleam.write_file(id, `/src/${file}`, text);
      }
      if (withCache) for (const { file, bytes } of cached) gleam.write_file_bytes(id, `/build/_gleam_artefacts/${file}`, bytes);
    };
    write(true);
    let usesCache = compileIn(id, WARM_UP_SOURCE, target).ok;
    if (!usesCache) {
      write(false);
      const warmUp = compileIn(id, WARM_UP_SOURCE, target);
      if (!warmUp.ok) throw new Error(`the Gleam compiler does not compile an empty module for ${target}: ${warmUp.error}`);
      usesCache = false;
    }
    ready.set(target, usesCache);
    return usesCache;
  };

  // JavaScript at once, as every Gleam tab starts there; Erlang with the first BEAM tab's run.
  setUp('javascript');

  return {
    compile(source, target = 'javascript') {
      setUp(target);
      return compileIn(PROJECTS[target].id, source, target);
    },
    get usesCache() {
      return ready.get('javascript') === true;
    },
    usesCacheFor(target) {
      return setUp(target);
    },
    dispose() {
      for (const target of ready.keys()) gleam.delete_project(PROJECTS[target].id);
      ready.clear();
    },
  };
}
