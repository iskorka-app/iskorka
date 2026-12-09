import { describeInstallError } from './install-errors.ts';
import type { PackageError } from './install-errors.ts';
import { parsePackageName } from './install-specs.ts';
import { loadNpmConfig } from './npm-config.ts';
import { installPackages, listInstalledPackages, removePackages } from './package-store.ts';
import type { InstalledPackage, PackageStoreLocation, RegistryOptions } from './package-store.ts';
import { packageVersions, searchPackages } from './registry-search.ts';
import type { FoundPackage, PackageVersions } from './registry-search.ts';
import { createSerialQueue } from './serial-queue.ts';

// The installer process of the app: one per app, apart
// from main and from the engine hosts of the tabs. It answers each request
// with the installed packages after it, or with an error a user can act on.
// Changes run one at a time, a listing too, so it never reads a half-done
// install. Searches and version lists only read the registry and run at once.

export type { FoundPackage, InstalledPackage, PackageError, PackageVersions, RegistryOptions };

export interface PackageHostSettings extends PackageStoreLocation {
  /** Laid over the npm settings from .npmrc; tests set `fetchRetries` here. */
  registry: RegistryOptions;
  /** The app's global environment variables: `${NAME}` in .npmrc can name them. */
  environment: Record<string, string>;
}

export type PackageHostRequest =
  | { type: 'install'; id: number; specs: string[] }
  | { type: 'remove'; id: number; names: string[] }
  | { type: 'list'; id: number }
  | { type: 'search'; id: number; text: string }
  | { type: 'versions'; id: number; name: string };

export type PackageHostReply =
  | { type: 'done'; id: number; installed: InstalledPackage[] }
  | { type: 'found'; id: number; results: FoundPackage[] }
  | { type: 'versions'; id: number; versions: PackageVersions }
  | { type: 'failed'; id: number; error: PackageError };

/** Main → installer process: `settings` once, then requests, and `environment` whenever the variables change. */
export type PackageHostMessage =
  | { type: 'settings'; settings: PackageHostSettings }
  | { type: 'environment'; variables: Record<string, string> }
  | PackageHostRequest;

export interface PackageHost {
  /** `overrides` go over the npm settings of this request, e.g. `offline` when the system has no network. */
  handle: (request: PackageHostRequest, overrides?: RegistryOptions) => Promise<PackageHostReply>;
  setEnvironment: (variables: Record<string, string>) => void;
}

export function createPackageHost(settings: PackageHostSettings): PackageHost {
  const enqueue = createSerialQueue();
  let environment = settings.environment;
  const perform = async (request: PackageHostRequest, overrides: RegistryOptions): Promise<PackageHostReply> => {
    const { id } = request;
    // .npmrc is read again for each request: an edit applies without a restart.
    const npm = async (): Promise<RegistryOptions> => ({
      ...(await loadNpmConfig(settings.storeDirectory, { ...process.env, ...environment })),
      ...settings.registry,
      ...overrides,
    });
    switch (request.type) {
      case 'install':
        return { type: 'done', id, installed: await enqueue(async () => installPackages(settings, request.specs, await npm())) };
      case 'remove':
        return { type: 'done', id, installed: await enqueue(async () => removePackages(settings, request.names, await npm())) };
      case 'list':
        return { type: 'done', id, installed: await enqueue(() => listInstalledPackages(settings.storeDirectory)) };
      case 'search':
        return { type: 'found', id, results: await searchPackages(request.text, settings, await npm()) };
      case 'versions':
        return { type: 'versions', id, versions: await packageVersions(parsePackageName(request.name), settings, await npm()) };
    }
  };
  return {
    handle: (request, overrides = {}) =>
      perform(request, overrides).catch((error: unknown): PackageHostReply => ({ type: 'failed', id: request.id, error: describeInstallError(error) })),
    setEnvironment: (variables) => {
      environment = variables;
    },
  };
}
