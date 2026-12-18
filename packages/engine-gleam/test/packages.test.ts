import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { builtPackages } from '../src/built-packages.ts';
import type { BuiltPackage } from '../src/built-packages.ts';
import { loadGleamCompiler } from '../src/compiler.ts';
import type { CompileTarget, GleamCompiler } from '../src/compiler.ts';
import { compileDiagnostics } from '../src/diagnostics.ts';
import { hostGleamPath } from '../src/native-gleam.ts';
import { wrapScript } from '../src/script-mode.ts';
import { loadScriptParser } from '../src/script-parser.ts';
import type { ScriptParser } from '../src/script-parser.ts';
import { vendorPaths } from '../src/vendor.ts';

// Packages built by the native gleam the app ships: fixtures `a`, which calls
// Erlang-only `b`, as path dependencies of a store project, so no test needs
// hex.pm.

const FIXTURES = fileURLToPath(new URL('fixtures/packages/', import.meta.url));
const TARGETS: CompileTarget[] = ['javascript', 'erlang'];

const work = mkdtempSync(path.join(os.tmpdir(), 'iskorka-gleam-packages-'));

/** A copy of the fixtures, its store built for both targets unless `build` is false; returns the store. */
function storeCopy(name: string, build = true): string {
  const root = path.join(work, name);
  cpSync(FIXTURES, root, { recursive: true });
  const store = path.join(root, 'store');
  // gleam wants the root package's src/, which has nothing in it.
  mkdirSync(path.join(store, 'src'));
  if (build) buildStore(store);
  return store;
}

function buildStore(store: string): void {
  for (const target of TARGETS) execFileSync(hostGleamPath(), ['build', '--target', target], { cwd: store, stdio: 'pipe' });
}

let store: string;
let compiler: GleamCompiler;
let parser: ScriptParser;

beforeAll(async () => {
  store = storeCopy('built');
  compiler = await loadGleamCompiler(vendorPaths, { packages: store });
  parser = await loadScriptParser();
}, 60_000);

afterAll(() => {
  compiler.dispose();
  rmSync(work, { recursive: true, force: true });
});

const GREETING = 'import a\n\npub fn main() {\n  a.greeting()\n}\n';

describe('built packages', () => {
  it("should list a store's path dependencies with their sources and each target's cache", () => {
    // gleam writes a path dependency's path as the file system spells it: on Windows the long name of a folder the temp path gives short (RUNNER~1).
    const real = (packages: BuiltPackage[]): BuiltPackage[] => packages.map(({ name, sources, cache }) => ({ name, sources: realpathSync.native(sources), cache: realpathSync.native(cache) }));
    for (const target of TARGETS) {
      expect(real(builtPackages(store, target))).toEqual(real([
        { name: 'a', sources: path.join(store, '..', 'a', 'src'), cache: path.join(store, 'build', 'dev', target, 'a', '_gleam_artefacts') },
        { name: 'b', sources: path.join(store, '..', 'b', 'src'), cache: path.join(store, 'build', 'dev', target, 'b', '_gleam_artefacts') },
      ]));
    }
  });

  it('should read a Windows path dependency, its backslashes escaped as TOML has them', () => {
    const root = path.join(work, 'escaped');
    mkdirSync(path.join(root, 'build', 'dev', 'erlang', 'a', '_gleam_artefacts'), { recursive: true });
    writeFileSync(path.join(root, 'manifest.toml'), 'packages = [\n  { name = "a", version = "1.0.0", build_tools = ["gleam"], requirements = [], source = "local", path = "C:\\\\Users\\\\me\\\\a" },\n]\n');
    expect(builtPackages(root, 'erlang')[0]?.sources).toBe(path.join(path.resolve(root, 'C:\\Users\\me\\a'), 'src'));
  });

  it('should take Hex packages from build/packages and leave out those the app vendors', () => {
    const root = path.join(work, 'hex');
    const names = ['gleam_stdlib', 'gleam_erlang', 'gleam_otp', 'lustre'];
    const lines = names.map((name) => `  { name = "${name}", version = "1.0.0", build_tools = ["gleam"], requirements = [], otp_app = "${name}", source = "hex", outer_checksum = "00" },`);
    mkdirSync(root);
    writeFileSync(path.join(root, 'manifest.toml'), `packages = [\n${lines.join('\n')}\n]\n\n[requirements]\nlustre = { version = ">= 5.0.0 and < 6.0.0" }\n`);
    for (const target of TARGETS) for (const name of names) mkdirSync(path.join(root, 'build', 'dev', target, name, '_gleam_artefacts'), { recursive: true });

    expect(builtPackages(root, 'javascript').map(({ name }) => name)).toEqual(['gleam_erlang', 'gleam_otp', 'lustre']);
    expect(builtPackages(root, 'erlang')).toEqual([{ name: 'lustre', sources: path.join(root, 'build', 'packages', 'lustre', 'src'), cache: path.join(root, 'build', 'dev', 'erlang', 'lustre', '_gleam_artefacts') }]);
    expect(builtPackages(path.join(work, 'nothing-built'), 'javascript')).toEqual([]);
  });
});

describe('Gleam compiler with packages', () => {
  // `a` calls Erlang-only `b`: checked again for JavaScript it would not
  // compile, so this compiles only from the native gleam's cache.
  it("should compile a tab that imports a package from the package's cache, on both targets", () => {
    const javascript = compiler.compile(GREETING, 'javascript');
    expect(javascript.ok && javascript.code).toContain('from "../a/a.mjs"');
    const erlang = compiler.compile(GREETING, 'erlang');
    expect(erlang.ok && erlang.code).toContain('a:greeting()');
    expect(compiler.packagesFailure('javascript')).toBeUndefined();
    expect(compiler.packagesFailure('erlang')).toBeUndefined();
  });

  it('should still refuse a JavaScript tab that calls an Erlang-only function of a package', () => {
    const result = compiler.compile('import b\n\npub fn main() {\n  b.node()\n}\n', 'javascript');
    expect(result.ok ? '' : result.error).toContain('Unsupported target');
    expect(compiler.compile('import b\n\npub fn main() {\n  b.node()\n}\n', 'erlang').ok).toBe(true);
  });

  // compiler-wasm's one package has no dependencies, so every import of a
  // package is "transitive" to it: the tab has nothing to fix.
  it('should keep the warning that a package is not a direct dependency off the tab', () => {
    const source = 'import a\na.greeting()';
    const parsed = parser.parse(source);
    if (!parsed.ok) throw new Error(`no parse, stopped at ${parsed.offset}`);
    const wrapped = wrapScript(source, parsed, { target: 'javascript' });
    const result = compiler.compile(wrapped.module, 'javascript');
    expect(result.warnings.join('\n')).toContain('Transitive dependency imported');

    expect(compileDiagnostics(result, wrapped, source)).toEqual({ diagnostics: [] });
  });

  it("should go on with the vendored libraries alone when a package's cache cannot be read", async () => {
    const broken = storeCopy('broken-cache');
    const cache = path.join(broken, 'build', 'dev', 'javascript', 'a', '_gleam_artefacts');
    for (const file of readdirSync(cache)) writeFileSync(path.join(cache, file), 'not a cache');
    const fallback = await loadGleamCompiler(vendorPaths, { packages: broken });
    try {
      expect(fallback.usesCache).toBe(true);
      expect(fallback.packagesFailure('javascript')).toBeTruthy();
      expect(fallback.compile('pub fn main() {\n  1\n}\n').ok).toBe(true);
      const imported = fallback.compile(GREETING);
      expect(imported.ok ? '' : imported.error).toContain('Unknown module');
    } finally {
      fallback.dispose();
    }
  }, 30_000);

  it('should see packages built after it started once told to read them again', async () => {
    const later = storeCopy('built-later', false);
    const reloading = await loadGleamCompiler(vendorPaths, { packages: later });
    try {
      for (const target of TARGETS) {
        const before = reloading.compile(GREETING, target);
        expect(before.ok ? '' : before.error).toContain('Unknown module');
      }
      buildStore(later);

      reloading.reloadPackages();

      for (const target of TARGETS) expect(reloading.compile(GREETING, target).ok).toBe(true);
      expect(reloading.usesCache).toBe(true);
    } finally {
      reloading.dispose();
    }
  }, 30_000);
});

// gleam_erlang comes into the store's JavaScript build with every package
// set, pinned: a JavaScript tab then imports gleam/erlang/process without an
// error, and the call is what fails.
describe('a JavaScript tab with gleam_erlang among the packages', () => {
  let erlangCompiler: GleamCompiler;

  beforeAll(async () => {
    const root = path.join(work, 'with-gleam-erlang');
    cpSync(vendorPaths.stdlibSources, path.join(root, 'gleam_stdlib', 'src'), { recursive: true });
    writeFileSync(path.join(root, 'gleam_stdlib', 'gleam.toml'), 'name = "gleam_stdlib"\nversion = "1.3.2"\n');
    cpSync(path.join(vendorPaths.erlangSources, 'gleam', 'erlang'), path.join(root, 'gleam_erlang', 'src', 'gleam', 'erlang'), { recursive: true });
    cpSync(path.join(vendorPaths.erlangSources, 'gleam_erlang_ffi.erl'), path.join(root, 'gleam_erlang', 'src', 'gleam_erlang_ffi.erl'));
    writeFileSync(path.join(root, 'gleam_erlang', 'gleam.toml'), 'name = "gleam_erlang"\nversion = "1.3.0"\n\n[dependencies]\ngleam_stdlib = { path = "../gleam_stdlib" }\n');
    const erlangStore = path.join(root, 'store');
    mkdirSync(path.join(erlangStore, 'src'), { recursive: true });
    writeFileSync(path.join(erlangStore, 'gleam.toml'), 'name = "store"\nversion = "1.0.0"\n\n[dependencies]\ngleam_erlang = { path = "../gleam_erlang" }\ngleam_stdlib = { path = "../gleam_stdlib" }\n');
    execFileSync(hostGleamPath(), ['build', '--target', 'javascript'], { cwd: erlangStore, stdio: 'pipe' });
    erlangCompiler = await loadGleamCompiler(vendorPaths, { packages: erlangStore });
  }, 60_000);

  afterAll(() => erlangCompiler.dispose());

  it('should fail the call as Unsupported target, with the hint to switch the tab to the BEAM', () => {
    const source = 'import gleam/erlang/process\nprocess.self()';
    const parsed = parser.parse(source);
    if (!parsed.ok) throw new Error(`no parse, stopped at ${parsed.offset}`);
    const wrapped = wrapScript(source, parsed, { target: 'javascript' });

    const { error } = compileDiagnostics(erlangCompiler.compile(wrapped.module, 'javascript'), wrapped, source);

    expect(error).toMatchObject({ line: 2 });
    expect(error?.message).toMatch(/^Unsupported target[\s\S]*Hint: This code needs an external the JavaScript target has no implementation of: switch the tab to Gleam · BEAM\.$/);
  });
});
