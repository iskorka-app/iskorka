// Hex packages of Gleam tabs: the renderer asks main, main runs the app's
// native gleam in the package store. Answers carry the installed packages
// after the change, or gleam's own text of what went wrong; IPC never
// rejects for an install error.

export const GLEAM_PACKAGES_LIST_CHANNEL = 'gleam-packages:list';
export const GLEAM_PACKAGES_INSTALL_CHANNEL = 'gleam-packages:install';
export const GLEAM_PACKAGES_REMOVE_CHANNEL = 'gleam-packages:remove';
/** Renderer → main: Gleam packages on Hex whose name or description matches (payload: text). */
export const GLEAM_PACKAGES_SEARCH_CHANNEL = 'gleam-packages:search';
/** Renderer → main: the versions of a package on Hex (payload: name). */
export const GLEAM_PACKAGES_VERSIONS_CHANNEL = 'gleam-packages:versions';
/** Main → every window: the installed Gleam packages changed and the compiler has them (payload: GleamPackage[]). */
export const GLEAM_PACKAGES_CHANGED_CHANNEL = 'gleam-packages:changed';

/** At most this many names in one request. */
export const MAX_GLEAM_PACKAGES_PER_REQUEST = 20;
/** Search text at most this long. */
export const MAX_GLEAM_SEARCH_LENGTH = 200;
/** A Hex package name, with an optional version as `gleam add` takes it: `lustre`, `lustre@5`, `lustre@5.2.1`. */
export const GLEAM_PACKAGE_SPEC = /^[a-z][a-z0-9_]{0,63}(@\d{1,6}(\.\d{1,6}){0,2})?$/;

/** A package the user installed: its requirement in gleam.toml and the version gleam chose. */
export interface GleamPackage {
  name: string;
  requirement: string;
  /** From manifest.toml; null until a build resolved it. */
  version: string | null;
}

/** A Gleam package Hex found: its newest stable version, or newest at all when it has no stable one. */
export interface FoundGleamPackage {
  name: string;
  version: string;
  description: string | null;
}

export interface GleamPackageError {
  /** EHEX: hex.pm did not answer as expected. */
  code: 'EGLEAM' | 'EINVALIDSPEC' | 'EHEX';
  message: string;
}

export type GleamPackagesResult = { ok: true; installed: GleamPackage[] } | { ok: false; error: GleamPackageError };
export type GleamSearchResult = { ok: true; results: FoundGleamPackage[] } | { ok: false; error: GleamPackageError };
/** A package's versions on Hex, newest first. */
export type GleamVersionsResult = { ok: true; versions: string[] } | { ok: false; error: GleamPackageError };
