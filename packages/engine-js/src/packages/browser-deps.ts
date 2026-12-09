import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync } from 'node:fs';
import { builtinModules, createRequire } from 'node:module';
import path from 'node:path';

import { initSync, parse as parseCommonJs } from 'cjs-module-lexer';
import { build } from 'esbuild';
import type { Plugin } from 'esbuild';
import { parseSync } from 'oxc-parser';

import { packageNameOf } from './package-names.ts';

// Packages of a Browser draft. The page has no node_modules:
// the engine host bundles the packages a run imports with esbuild, in one
// build with code splitting so that `react` and `react-dom/client` share one
// React, and the page maps the bare specifiers to the bundles with an import
// map. A package is looked up as in Node: in node_modules above the working
// folder first, then in the package store. Bundles are cached by what they
// were built from; a reinstall or another version builds anew.

export interface BrowserDepsOptions {
  workingDirectory: string;
  packageStoreDirectory: string;
  /** Root of the bundle cache: one folder per set of bundles. */
  cacheDirectory: string;
}

export interface BrowserDeps {
  /** Folder of these bundles under the cache root. */
  folder: string;
  /** Bundle file (inside `folder`) of each bare specifier. */
  files: Record<string, string>;
}

/** A specifier the bundles cannot serve, with a message in Node's words where Node has one. */
export class BrowserDepsError extends Error {
  readonly specifier: string;

  constructor(message: string, specifier: string) {
    super(message);
    this.name = 'Error';
    this.specifier = specifier;
  }
}

const URL_SCHEME = /^[a-z][a-z0-9+.-]*:/i;
const NODE_BUILTINS = new Set(builtinModules);
// The development build of libraries: their warnings help while trying code out.
const NODE_ENV = 'development';
const IDENTIFIER = /^[A-Za-z_$][\w$]*$/;
const ENTRY_NAMESPACE = 'iskorka-browser-entry';
/** Changes whenever the way bundles are built changes, so a cache built the old way is not served. */
const BUNDLE_FORMAT = 2;
/** Sets of bundles kept; each new import set of any draft adds one. */
const MAX_CACHED_SETS = 32;

/** A package or a Node module (`node:fs` included), not a file or a URL. */
export const isBareSpecifier = (specifier: string): boolean =>
  specifier.startsWith('node:') || (!specifier.startsWith('.') && !specifier.startsWith('/') && !URL_SCHEME.test(specifier));

/** The bare specifiers a module imports, static and literal dynamic ones, in source order. */
export function bareImportsOf(code: string): string[] {
  const { module } = parseSync('module.js', code, { sourceType: 'module' });
  const specifiers = [
    ...module.staticImports.map((entry) => entry.moduleRequest.value),
    ...module.staticExports.flatMap((entry) => entry.entries.flatMap((exported) => (exported.moduleRequest ? [exported.moduleRequest.value] : []))),
    ...module.dynamicImports.flatMap(({ moduleRequest }) => {
      const literal = /^(['"])(.*)\1$/.exec(code.slice(moduleRequest.start, moduleRequest.end));
      return literal?.[2] === undefined ? [] : [literal[2]];
    }),
  ];
  return [...new Set(specifiers.filter(isBareSpecifier))];
}

/** Bundle file name of a specifier: `react-dom/client` → `react-dom_2fclient.js`, unique per specifier. */
export const bundleFileOf = (specifier: string): string => `${specifier.replace(/[^a-zA-Z0-9.-]/g, (character) => `_${character.charCodeAt(0).toString(16)}`)}.js`;

/** The folder a package comes from, as Node looks it up for the tab; undefined when it is nowhere. */
function packageFolder(name: string, options: BrowserDepsOptions): string | undefined {
  const fromWorkingDirectory = createRequire(path.join(options.workingDirectory, 'package.json')).resolve.paths(name) ?? [];
  const folders = [...fromWorkingDirectory, path.join(options.packageStoreDirectory, 'node_modules')];
  return folders.map((folder) => path.join(folder, name)).find((folder) => existsSync(path.join(folder, 'package.json')));
}

function checkSpecifier(specifier: string, options: BrowserDepsOptions): string {
  if (isNodeBuiltin(specifier)) {
    throw new BrowserDepsError(`'${specifier}' is a Node module; the Browser environment has none. Switch the draft to Browser + Node to use it.`, specifier);
  }
  const folder = packageFolder(packageNameOf(specifier), options);
  if (!folder) throw new BrowserDepsError(`Cannot find package '${packageNameOf(specifier)}'. Install it in the Packages panel.`, specifier);
  return folder;
}

let lexerReady = false;

/** Names a CommonJS module exports, following `module.exports = require(…)` re-exports as Node does. */
function commonJsExports(file: string, seen = new Set<string>()): string[] {
  if (seen.has(file)) return [];
  seen.add(file);
  if (!lexerReady) {
    initSync();
    lexerReady = true;
  }
  const { exports, reexports } = parseCommonJs(readFileSync(file, 'utf8'), file);
  const requireHere = createRequire(file);
  const reexported = reexports.flatMap((request) => {
    try {
      return commonJsExports(requireHere.resolve(request), seen);
    } catch {
      // A re-export that does not resolve in Node adds no names; the bundle reports it if it matters.
      return [];
    }
  });
  return [...new Set([...exports, ...reexported])];
}

/**
 * An entry for a CommonJS package: its named exports as ES exports, which
 * esbuild cannot know for CommonJS by itself, plus `default` as the module
 * itself, so `import { useState } from 'react'` works as in a bundler.
 */
function commonJsEntry(specifier: string, file: string): string {
  const names = commonJsExports(file).filter((name) => IDENTIFIER.test(name) && name !== 'default' && name !== '__esModule');
  const source = JSON.stringify(specifier);
  return [`import * as m from ${source};`, `export default m.default;`, ...(names.length > 0 ? [`export const { ${names.join(', ')} } = m;`] : [])].join('\n');
}

/** Whether a package's entry file is an ES module, and whether it has a default export. */
function esModuleShape(file: string): { esModule: boolean; hasDefault: boolean } {
  const { module } = parseSync(file, readFileSync(file, 'utf8'), { sourceType: 'unambiguous' });
  const hasDefault = module.staticExports.some((entry) => entry.entries.some(({ exportName }) => exportName.kind === 'Default' || exportName.name === 'default'));
  return { esModule: module.hasModuleSyntax, hasDefault };
}

/** Lets each entry go through a module of ours, which re-exports a CommonJS package under its names. */
function entriesPlugin(resolveDir: string): Plugin {
  return {
    name: 'iskorka-browser-entries',
    setup(builder) {
      builder.onResolve({ filter: /.*/ }, (args) => (args.kind === 'entry-point' ? { path: args.path, namespace: ENTRY_NAMESPACE } : undefined));
      builder.onLoad({ filter: /.*/, namespace: ENTRY_NAMESPACE }, async (args) => {
        const resolved = await builder.resolve(args.path, { kind: 'import-statement', resolveDir });
        if (resolved.errors.length > 0) return { errors: resolved.errors };
        const { esModule, hasDefault } = esModuleShape(resolved.path);
        const source = JSON.stringify(args.path);
        const contents = esModule ? `export * from ${source};${hasDefault ? `\nexport { default } from ${source};` : ''}` : commonJsEntry(args.path, resolved.path);
        return { contents, resolveDir, loader: 'js' };
      });
    },
  };
}

export const isNodeBuiltin = (specifier: string): boolean => specifier.startsWith('node:') || NODE_BUILTINS.has(specifier);

/**
 * The file Node would load for a package specifier in the tab (Browser +
 * Node): from the working folder up, then the package store.
 */
export function resolveForNode(specifier: string, options: Pick<BrowserDepsOptions, 'workingDirectory' | 'packageStoreDirectory'>): string {
  for (const from of [options.workingDirectory, options.packageStoreDirectory]) {
    try {
      return createRequire(path.join(from, 'package.json')).resolve(specifier);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'MODULE_NOT_FOUND') throw error;
    }
  }
  throw new BrowserDepsError(`Cannot find package '${packageNameOf(specifier)}'. Install it in the Packages panel.`, specifier);
}

/** What a set of bundles depends on: the specifiers and the installed state of their packages. */
function cacheKey(specifiers: string[], folders: string[], options: BrowserDepsOptions): string {
  const hash = createHash('sha256');
  hash.update(JSON.stringify({ format: BUNDLE_FORMAT, specifiers, workingDirectory: options.workingDirectory }));
  for (const folder of folders) {
    const manifest = path.join(folder, 'package.json');
    hash.update(`${manifest}:${statSync(manifest).mtimeMs}:${readFileSync(manifest, 'utf8')}`);
  }
  const lock = path.join(options.packageStoreDirectory, 'package-lock.json');
  if (existsSync(lock)) hash.update(readFileSync(lock));
  return hash.digest('hex').slice(0, 16);
}

/** Drops the least recently built sets beyond the limit, and leftovers of cut-short builds. */
function pruneCache(cacheDirectory: string): void {
  const sets = readdirSync(cacheDirectory, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => ({ folder: path.join(cacheDirectory, entry.name), builtAt: statSync(path.join(cacheDirectory, entry.name)).mtimeMs }))
    .sort((a, b) => b.builtAt - a.builtAt);
  for (const { folder } of sets.slice(MAX_CACHED_SETS)) rmSync(folder, { recursive: true, force: true });
}

/**
 * Bundles the packages of these bare specifiers for the page, or finds them in
 * the cache. Throws BrowserDepsError for a specifier that cannot be served.
 */
export async function bundleBrowserDeps(specifiers: readonly string[], options: BrowserDepsOptions): Promise<BrowserDeps> {
  const sorted = [...new Set(specifiers)].sort();
  const folders = sorted.map((specifier) => checkSpecifier(specifier, options));
  const folder = cacheKey(sorted, folders, options);
  const files = Object.fromEntries(sorted.map((specifier) => [specifier, bundleFileOf(specifier)]));
  const outdir = path.join(options.cacheDirectory, folder);
  if (existsSync(outdir)) return { folder, files };

  // Built aside and renamed when complete, so a cut-short build is never served.
  const partial = `${outdir}.partial-${process.pid}-${Date.now()}`;
  mkdirSync(options.cacheDirectory, { recursive: true });
  try {
    await build({
      entryPoints: sorted.map((specifier) => ({ in: specifier, out: bundleFileOf(specifier).replace(/\.js$/, '') })),
      outdir: partial,
      bundle: true,
      splitting: true,
      format: 'esm',
      platform: 'browser',
      target: 'esnext',
      // Classes keep their names in the output (p5 would show as p53): esbuild renames clashes in one scope.
      keepNames: true,
      absWorkingDir: options.workingDirectory,
      // After the node_modules above the working folder: the package store.
      nodePaths: [path.join(options.packageStoreDirectory, 'node_modules')],
      define: { 'process.env.NODE_ENV': JSON.stringify(NODE_ENV) },
      plugins: [entriesPlugin(options.workingDirectory)],
      logLevel: 'silent',
      chunkNames: 'chunks/[name]-[hash]',
    });
    renameSync(partial, outdir);
    pruneCache(options.cacheDirectory);
  } catch (error) {
    rmSync(partial, { recursive: true, force: true });
    throw error;
  }
  return { folder, files };
}
