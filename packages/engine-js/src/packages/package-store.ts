import Arborist from '@npmcli/arborist';
import { mkdir, readFile, readdir, realpath, rmdir } from 'node:fs/promises';
import path from 'node:path';

import pacote from 'pacote';

import { isNetworkError } from './install-errors.ts';
import { parseInstallSpec, parsePackageName } from './install-specs.ts';
import { typedPackageName, typesPackageName } from './package-names.ts';
import { hasOwnTypes } from './package-types.ts';

// The package store is an npm project of its own: its package.json lists the
// installed packages with the ranges the user chose, package-lock.json and
// node_modules hold them with their dependencies. @npmcli/arborist installs
// into it and pacote fetches through the download cache, so no system Node or
// npm CLI is needed. Install scripts never run.

export interface PackageStoreLocation {
  storeDirectory: string;
  downloadCacheDirectory: string;
}

/**
 * npm options for arborist and pacote, as npm's config flattens them
 * (npm-config.ts), and the ones tests set directly. The installer's own
 * choices (store, cache, no install scripts) always win over them.
 */
export interface RegistryOptions {
  [option: string]: unknown;
  /** Registry URL; npm's public registry when absent. */
  registry?: string;
  /** Use only the download cache, never the network. */
  offline?: boolean;
  /** Retries of a failed request; npm's default (2, with a backoff of seconds) when absent. */
  fetchRetries?: number;
}

export interface InstalledPackage {
  name: string;
  /** The range in the store's package.json, as the user asked for it or npm saved it. */
  range: string;
  /** The version in node_modules. */
  version: string;
  /** The package has preinstall, install or postinstall scripts, which were not run. */
  hasInstallScript: boolean;
  /** For an `@types/…` package installed with the package it types: that package. */
  typesFor?: string;
}

interface StoreManifest {
  dependencies?: Record<string, string>;
}

interface StoreLockfile {
  packages?: Record<string, { version?: string; hasInstallScript?: boolean }>;
}

// Arborist compares the path it is given with the real paths it finds on disk.
// Through a symlink (macOS: /var → /private/var, a linked home) it would write
// `../../private/var/…` keys into the lockfile and lose every version.
async function realStoreDirectory(storeDirectory: string): Promise<string> {
  await mkdir(storeDirectory, { recursive: true });
  return realpath(storeDirectory);
}

async function arboristFor(location: PackageStoreLocation, options: RegistryOptions, savePrefix = '^'): Promise<Arborist> {
  return new Arborist({
    ...options,
    path: await realStoreDirectory(location.storeDirectory),
    cache: location.downloadCacheDirectory,
    ignoreScripts: true,
    audit: false,
    fund: false,
    savePrefix,
  });
}

/** Arborist leaves the folder of a scope behind when its last package goes. */
async function removeEmptyScopes(storeDirectory: string): Promise<void> {
  const nodeModules = path.join(storeDirectory, 'node_modules');
  const entries = await readdir(nodeModules, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    if (!entry.isDirectory() || !entry.name.startsWith('@')) continue;
    const scope = path.join(nodeModules, entry.name);
    if ((await readdir(scope)).length === 0) await rmdir(scope);
  }
}

async function readJson<T>(filePath: string): Promise<T | undefined> {
  try {
    return JSON.parse(await readFile(filePath, 'utf8')) as T;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
}

/** Installed packages only, not their dependencies. */
export async function listInstalledPackages(storeDirectory: string): Promise<InstalledPackage[]> {
  const manifest = await readJson<StoreManifest>(path.join(storeDirectory, 'package.json'));
  const lockfile = await readJson<StoreLockfile>(path.join(storeDirectory, 'package-lock.json'));
  const dependencies = manifest?.dependencies ?? {};
  return Object.entries(dependencies)
    .map(([name, range]): InstalledPackage => {
      const locked = lockfile?.packages?.[`node_modules/${name}`];
      const typed = typedPackageName(name);
      return {
        name,
        range,
        version: locked?.version ?? '',
        hasInstallScript: locked?.hasInstallScript === true,
        ...(typed && typed in dependencies ? { typesFor: typed } : {}),
      };
    })
    .sort((left, right) => left.name.localeCompare(right.name));
}

/**
 * Installs `name`, `name@range`, `name@tag` or `name@version` (scoped names
 * too) and saves them as installed packages. An exact version is saved as
 * is; anything else as npm saves it, `^` and the version installed.
 */
export async function installPackages(location: PackageStoreLocation, specs: string[], options: RegistryOptions = {}): Promise<InstalledPackage[]> {
  try {
    return await installOnce(location, specs, options);
  } catch (error) {
    // Without a network, what the download cache holds still installs.
    // Online, npm asks the registry for the newest versions first.
    if (options.offline || !isNetworkError(error)) throw error;
    try {
      return await installOnce(location, specs, { ...options, offline: true });
    } catch (offlineError) {
      throw (offlineError as { code?: unknown }).code === 'ENOTCACHED' ? error : offlineError;
    }
  }
}

async function installOnce(location: PackageStoreLocation, specs: string[], options: RegistryOptions): Promise<InstalledPackage[]> {
  const parsed = specs.map(parseInstallSpec);
  const exact = parsed.filter((spec) => spec.exact).map((spec) => spec.spec);
  const ranged = parsed.filter((spec) => !spec.exact).map((spec) => spec.spec);
  if (ranged.length > 0) await (await arboristFor(location, options)).reify({ add: ranged, save: true });
  if (exact.length > 0) await (await arboristFor(location, options, '')).reify({ add: exact, save: true });
  const companions = await missingTypesCompanions(location, parsed.map((spec) => spec.name), options);
  if (companions.length > 0) await (await arboristFor(location, options)).reify({ add: companions, save: true });
  return listInstalledPackages(location.storeDirectory);
}

/**
 * `@types/…` packages for the given installed packages that ship no typings,
 * when the registry has them. A failed lookup only
 * means no typings: it never fails the install.
 */
async function missingTypesCompanions(location: PackageStoreLocation, names: string[], options: RegistryOptions): Promise<string[]> {
  const nodeModules = path.join(location.storeDirectory, 'node_modules');
  const lookups = names
    .filter((name) => typedPackageName(name) === undefined)
    .map(async (name) => {
      const typesName = typesPackageName(name);
      if ((await hasOwnTypes(path.join(nodeModules, name))) || (await hasOwnTypes(path.join(nodeModules, typesName)))) return undefined;
      try {
        await pacote.manifest(typesName, { ...options, cache: location.downloadCacheDirectory });
        return typesName;
      } catch {
        return undefined;
      }
    });
  return (await Promise.all(lookups)).filter((name): name is string => name !== undefined);
}

/** Removes installed packages, the `@types/…` installed with them, and the dependencies nothing else needs. */
export async function removePackages(location: PackageStoreLocation, names: string[], options: RegistryOptions = {}): Promise<InstalledPackage[]> {
  const packageNames = names.map(parsePackageName);
  const installed = await listInstalledPackages(location.storeDirectory);
  const companions = installed.filter((entry) => entry.typesFor !== undefined && packageNames.includes(entry.typesFor)).map((entry) => entry.name);
  await (await arboristFor(location, options)).reify({ rm: [...packageNames, ...companions], save: true });
  await removeEmptyScopes(location.storeDirectory);
  return listInstalledPackages(location.storeDirectory);
}
