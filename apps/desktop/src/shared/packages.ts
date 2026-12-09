// Packages in the package store: the renderer asks main, main asks the
// installer process. Answers carry the installed packages after the change,
// or an error the user can act on; IPC never rejects for an install error.

import type { FoundPackage, InstalledPackage, PackageError, PackageVersions } from '@iskorka/engine-js/package-host';
import type { PackageTypes } from '@iskorka/engine-js/package-types';

export type { FoundPackage, InstalledPackage, PackageError, PackageTypes, PackageVersions };

export const PACKAGES_LIST_CHANNEL = 'packages:list';
export const PACKAGES_INSTALL_CHANNEL = 'packages:install';
export const PACKAGES_REMOVE_CHANNEL = 'packages:remove';
export const PACKAGES_SEARCH_CHANNEL = 'packages:search';
export const PACKAGES_VERSIONS_CHANNEL = 'packages:versions';
/** Renderer → main: typings of the package a draft imports (payload: draft id, its chosen working folder or null, specifier). */
export const PACKAGES_TYPES_CHANNEL = 'packages:types';
/** Main → every window: the installed packages changed (payload: InstalledPackage[]). */
export const PACKAGES_CHANGED_CHANNEL = 'packages:changed';

/** At most this many specs or names in one request, each at most this long: npm names stay far below. */
export const MAX_PACKAGES_PER_REQUEST = 50;
export const MAX_SPEC_LENGTH = 512;

export type PackagesResult = { ok: true; installed: InstalledPackage[] } | { ok: false; error: PackageError };
export type PackageSearchResult = { ok: true; results: FoundPackage[] } | { ok: false; error: PackageError };
export type PackageVersionsResult = { ok: true; versions: PackageVersions } | { ok: false; error: PackageError };
