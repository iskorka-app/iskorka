import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

import type { CompileTarget } from './compiler.ts';

// The packages a Gleam project's `gleam build` built, as compiler-wasm takes
// them: each one's sources and the native compiler's cache of them for a
// target. manifest.toml says where the sources are: a Hex package's under
// build/packages/, a path dependency's at its path, which gleam reads in place.

export interface BuiltPackage {
  name: string;
  /** The package's src/. */
  sources: string;
  /** Its .cache and .cache_meta files for the target. */
  cache: string;
}

/** Packages the vendored project has already, with a cache from the same sources. */
const VENDORED: Readonly<Record<CompileTarget, ReadonlySet<string>>> = {
  javascript: new Set(['gleam_stdlib']),
  erlang: new Set(['gleam_stdlib', 'gleam_erlang', 'gleam_otp']),
};

/** One line of manifest.toml's `packages`: `{ name = "a", …, source = "local", path = "../a" },`. */
const PACKAGE_LINE = /^\s*\{\s*name\s*=\s*"([^"]+)"(.*)\}\s*,?\s*$/;
/** A string field of that line; TOML escapes a Windows path's backslashes. */
const field = (rest: string, key: string): string | undefined => new RegExp(`\\b${key}\\s*=\\s*"((?:[^"\\\\]|\\\\.)*)"`).exec(rest)?.[1]?.replace(/\\(["\\])/g, '$1');

/**
 * The packages of the project at `root` built for `target`, but those the
 * vendored project has. None before the first build; a package built for the
 * other target only is left out.
 */
export function builtPackages(root: string, target: CompileTarget): BuiltPackage[] {
  const manifest = path.join(root, 'manifest.toml');
  if (!existsSync(manifest)) return [];
  const packages: BuiltPackage[] = [];
  for (const line of readFileSync(manifest, 'utf8').split('\n')) {
    const match = PACKAGE_LINE.exec(line);
    if (!match) continue;
    const [, name = '', rest = ''] = match;
    if (VENDORED[target].has(name)) continue;
    const local = field(rest, 'source') === 'local' ? field(rest, 'path') : undefined;
    const sources = path.join(local === undefined ? path.join(root, 'build', 'packages', name) : path.resolve(root, local), 'src');
    const cache = path.join(root, 'build', 'dev', target, name, '_gleam_artefacts');
    if (existsSync(cache)) packages.push({ name, sources, cache });
  }
  return packages;
}
