import type { Dirent } from 'node:fs';
import { readFile, readdir } from 'node:fs/promises';
import { isBuiltin } from 'node:module';
import path from 'node:path';

import { packageNameOf, typesPackageName } from './package-names.ts';

// Typings of packages for the editor. A package without
// typings of its own gets its `@types/…` package installed next to it; the
// editor then asks for the declaration files of each package a tab imports,
// with those of the packages they import in turn.

/** Typings bigger than this are cut short: the editor's TypeScript worker would pay for them in memory. */
const MAX_TYPES_BYTES = 24 * 1024 * 1024;
const DECLARATION_FILE = /\.d\.[cm]?ts$/;
// Folders like ts4.8/ hold typings for older TypeScript versions; Monaco's is newer.
const OLD_TYPESCRIPT_FOLDER = /^ts\d/;

interface PackageManifest {
  types?: unknown;
  typings?: unknown;
  exports?: unknown;
  dependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
}

/** Declaration files by `file:///node_modules/<package>/<file>`, where the editor's TypeScript resolves imports. */
export type PackageTypes = { status: 'typed'; files: Record<string, string> } | { status: 'untyped' } | { status: 'missing' };

async function readManifest(packageDirectory: string): Promise<PackageManifest | undefined> {
  try {
    return JSON.parse(await readFile(path.join(packageDirectory, 'package.json'), 'utf8')) as PackageManifest;
  } catch {
    return undefined;
  }
}

function exportsMentionTypes(exports: unknown): boolean {
  if (typeof exports === 'string') return DECLARATION_FILE.test(exports);
  if (typeof exports !== 'object' || exports === null) return false;
  return Object.entries(exports).some(([key, value]) => key === 'types' || exportsMentionTypes(value));
}

/** The package ships typings: `types`, `typings`, a `types` condition in `exports`, or an index.d.ts. */
export async function hasOwnTypes(packageDirectory: string): Promise<boolean> {
  const manifest = await readManifest(packageDirectory);
  if (!manifest) return false;
  if (manifest.types || manifest.typings || exportsMentionTypes(manifest.exports)) return true;
  const files: string[] = await readdir(packageDirectory).catch(() => []);
  return files.includes('index.d.ts');
}

async function declarationFiles(directory: string, relative = ''): Promise<string[]> {
  const entries: Dirent[] = await readdir(path.join(directory, relative), { withFileTypes: true }).catch(() => []);
  const nested = await Promise.all(
    entries.map(async (entry) => {
      const child = path.posix.join(relative, entry.name);
      if (entry.isDirectory()) return entry.name === 'node_modules' || OLD_TYPESCRIPT_FOLDER.test(entry.name) ? [] : declarationFiles(directory, child);
      return DECLARATION_FILE.test(entry.name) ? [child] : [];
    }),
  );
  return nested.flat();
}

/**
 * Typings of the package `specifier` names, from the first of the
 * `nodeModulesDirectories` that has it (the package store, then the
 * node_modules above a tab's working folder): its own declarations or its
 * `@types` package, plus those of the packages they depend on. A Node module
 * named without `node:` (`fs`) is not missing: there is nothing to install.
 */
export async function readPackageTypes(nodeModulesDirectories: readonly string[], specifier: string): Promise<PackageTypes> {
  const name = packageNameOf(specifier);
  let root: string | undefined;
  for (const directory of nodeModulesDirectories) {
    if (await readManifest(path.join(directory, name))) {
      root = directory;
      break;
    }
  }
  if (!root) return { status: isBuiltin(name) ? 'untyped' : 'missing' };

  const files: Record<string, string> = {};
  let bytes = 0;
  let typedItself = false;
  const queue = [name, typesPackageName(name)];
  const seen = new Set<string>();
  while (queue.length > 0 && bytes < MAX_TYPES_BYTES) {
    const current = queue.shift() ?? '';
    if (seen.has(current)) continue;
    seen.add(current);
    const directory = path.join(root, current);
    const manifest = await readManifest(directory);
    if (!manifest) continue;
    const declarations = await declarationFiles(directory);
    if (declarations.length === 0) continue;
    if (current === name || current === typesPackageName(name)) typedItself = true;
    files[`file:///node_modules/${current}/package.json`] = JSON.stringify(manifest);
    for (const file of declarations) {
      const text = await readFile(path.join(directory, file), 'utf8');
      bytes += text.length;
      files[`file:///node_modules/${current}/${file}`] = text;
    }
    for (const dependency of Object.keys({ ...manifest.dependencies, ...manifest.peerDependencies })) {
      queue.push(dependency, typesPackageName(dependency));
    }
  }
  return typedItself ? { status: 'typed', files } : { status: 'untyped' };
}
