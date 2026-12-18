import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';

import { VENDOR_DIRECTORY, vendorPaths, vendoredPackageVersions } from '../src/vendor.ts';
import type { VendorManifest } from '../src/vendor.ts';

type GleamWasm = typeof import('../vendor/compiler/gleam_wasm.js');

const manifest: VendorManifest = JSON.parse(readFileSync(vendorPaths.manifest, 'utf8'));

const vendoredFiles = (root: string): string[] =>
  readdirSync(root, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => path.relative(root, path.join(entry.parentPath, entry.name)).split(path.sep).join('/'))
    .filter((file) => file !== 'manifest.json')
    .sort();

const SNIPPET = `import gleam/dict
import gleam/list

pub fn main() {
  #(list.map([1, 2, 3], fn(x) { x * 2 }), dict.from_list([#("a", 1)]))
}
`;

describe('vendored Gleam', () => {
  // The compiler never checks a cache against its sources (every file of its
  // file system is dated 1991): only this keeps the two from one build.
  it('should hold exactly the files of its manifest, byte for byte', () => {
    const files = vendoredFiles(VENDOR_DIRECTORY);
    expect(files).toEqual(Object.keys(manifest.files).sort());
    const changed = files.filter((file) => createHash('sha256').update(readFileSync(path.join(VENDOR_DIRECTORY, file))).digest('hex') !== manifest.files[file]);
    expect(changed).toEqual([]);
  });

  // The native gleam builds the packages whose cache compiler-wasm reads:
  // only a gleam of the same version writes a cache it can read.
  it("should pin a native gleam of the compiler's version for every platform the app is built for", () => {
    const release = `https://github.com/gleam-lang/gleam/releases/download/v${manifest.gleam}/gleam-v${manifest.gleam}-`;
    expect(Object.keys(manifest.nativeGleam).sort()).toEqual(['darwin-arm64', 'darwin-x64', 'linux-arm64', 'linux-x64', 'win32-x64']);
    for (const { url, sha256 } of Object.values(manifest.nativeGleam)) {
      expect(url.startsWith(release)).toBe(true);
      expect(sha256).toMatch(/^[0-9a-f]{64}$/);
    }
  });

  it('should name the version of each package it vendors, which a package store pins', () => {
    expect(vendoredPackageVersions(manifest)).toEqual({ gleam_stdlib: manifest.gleamStdlib, gleam_erlang: '1.3.0', gleam_otp: '1.3.0' });
  });

  it('should compile a snippet against the stdlib from the cache, without rebuilding the stdlib', async () => {
    const gleam: GleamWasm = await import(pathToFileURL(vendorPaths.compilerModule).href);
    gleam.initSync({ module: readFileSync(vendorPaths.compilerWasm) });
    const project = 1;
    for (const file of vendoredFiles(vendorPaths.stdlibSources)) {
      const text = readFileSync(path.join(vendorPaths.stdlibSources, file), 'utf8');
      if (file.endsWith('.gleam')) gleam.write_module(project, file.replace(/\.gleam$/, ''), text);
      else gleam.write_file(project, `/src/${file}`, text);
    }
    for (const file of vendoredFiles(vendorPaths.stdlibCache)) {
      gleam.write_file_bytes(project, `/build/_gleam_artefacts/${file}`, new Uint8Array(readFileSync(path.join(vendorPaths.stdlibCache, file))));
    }
    gleam.write_module(project, 'main', SNIPPET);

    gleam.compile_package(project, 'javascript');

    expect(gleam.read_compiled_javascript(project, 'main')).toContain('from "./gleam/list.mjs"');
    // Taken from the cache: the stdlib was not compiled again.
    expect(gleam.read_compiled_javascript(project, 'gleam/list')).toBeUndefined();
    expect(gleam.pop_warning(project)).toBeUndefined();
    gleam.delete_project(project);
  });

  // Gleam on the BEAM: the packages a BEAM tab may import, from their Erlang-target cache.
  it('should compile a snippet with gleam_erlang for the Erlang target from the cache', async () => {
    const gleam: GleamWasm = await import(pathToFileURL(vendorPaths.compilerModule).href);
    gleam.initSync({ module: readFileSync(vendorPaths.compilerWasm) });
    const project = 2;
    for (const file of vendoredFiles(vendorPaths.erlangSources)) {
      const text = readFileSync(path.join(vendorPaths.erlangSources, file), 'utf8');
      if (file.endsWith('.gleam')) gleam.write_module(project, file.replace(/\.gleam$/, ''), text);
      else gleam.write_file(project, `/src/${file}`, text);
    }
    for (const file of vendoredFiles(vendorPaths.erlangCache)) {
      gleam.write_file_bytes(project, `/build/_gleam_artefacts/${file}`, new Uint8Array(readFileSync(path.join(vendorPaths.erlangCache, file))));
    }
    gleam.write_module(project, 'main', 'import gleam/erlang/process\n\npub fn main() {\n  process.self()\n}\n');

    gleam.compile_package(project, 'erlang');

    expect(gleam.read_compiled_erlang(project, 'main')).toContain('-spec main() -> gleam@erlang@process:pid_().');
    expect(gleam.read_compiled_erlang(project, 'gleam/erlang/process')).toBeUndefined();
    gleam.delete_project(project);
  });

  it('should name the fields of the records the BEAM packages define', () => {
    const labels: Record<string, Array<{ module: string; variant: string; labels: Array<string | null> }>> = JSON.parse(readFileSync(vendorPaths.erlangLabels, 'utf8'));
    expect(labels['abnormal/2']).toEqual([{ module: 'gleam/erlang/process', variant: 'Abnormal', labels: ['reason'] }]);
    // A variant whose name has capitals in a row, as the compiler tags it.
    expect(Object.keys(labels).every((key) => /^[a-z][a-z0-9_]*\/\d+$/.test(key))).toBe(true);
  });
});
