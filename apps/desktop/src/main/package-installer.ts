import { app, utilityProcess } from 'electron';
import type { UtilityProcess } from 'electron';
import path from 'node:path';

import type { PackageHostMessage, PackageHostReply, PackageHostRequest } from '@iskorka/engine-js/package-host';

import packageHostPath from '../engine/package-host.ts?modulePath';
import type { PackageSearchResult, PackageVersionsResult, PackagesResult } from '../shared/packages.ts';

const PACKAGE_STORE_DIRECTORY = 'package-store';
const DOWNLOAD_CACHE_DIRECTORY = 'download-cache';

/** Where the engine hosts look for packages and the installer puts them. */
export const packageStoreDirectory = (): string => path.join(app.getPath('userData'), PACKAGE_STORE_DIRECTORY);

/** Where a run of a tab in `workingDirectory` finds packages, in the order the editor looks for their typings: the store, then each node_modules above. */
export function packageFolders(workingDirectory: string): string[] {
  const folders = [path.join(packageStoreDirectory(), 'node_modules')];
  for (let directory = workingDirectory; ; directory = path.dirname(directory)) {
    folders.push(path.join(directory, 'node_modules'));
    if (path.dirname(directory) === directory) return folders;
  }
}

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;
type InstallerRequest = DistributiveOmit<PackageHostRequest, 'id'>;
/** Requests that change the package store, or list it. */
export type StoreRequest = Extract<InstallerRequest, { type: 'install' | 'remove' | 'list' }>;

const unexpected = (reply: PackageHostReply) => ({
  ok: false as const,
  error: reply.type === 'failed' ? reply.error : { code: 'EUNEXPECTED', message: `The installer answered ${reply.type}.` },
});

// The installer process starts with the first request
// and serves the app until it quits. If it dies, the requests in flight fail
// and the next request starts a new one. Its npm settings come from .npmrc
// (the package store's and the user's); `${NAME}` there can name the app's
// environment variables, which it gets at start and after every change.
export class PackageInstaller {
  #host: UtilityProcess | undefined;
  #nextId = 1;
  readonly #pending = new Map<number, (reply: PackageHostReply) => void>();
  readonly #environment: () => Promise<Record<string, string>>;
  /** Settles once the process has its settings; requests wait for it. */
  #ready: Promise<void> = Promise.resolve();

  constructor(environment: () => Promise<Record<string, string>>) {
    this.#environment = environment;
  }

  /** The app's environment variables changed. */
  setEnvironment(variables: Record<string, string>): void {
    const message: PackageHostMessage = { type: 'environment', variables };
    this.#host?.postMessage(message);
  }

  async store(request: StoreRequest): Promise<PackagesResult> {
    const reply = await this.#send(request);
    return reply.type === 'done' ? { ok: true, installed: reply.installed } : unexpected(reply);
  }

  async search(text: string): Promise<PackageSearchResult> {
    const reply = await this.#send({ type: 'search', text });
    return reply.type === 'found' ? { ok: true, results: reply.results } : unexpected(reply);
  }

  async versions(name: string): Promise<PackageVersionsResult> {
    const reply = await this.#send({ type: 'versions', name });
    return reply.type === 'versions' ? { ok: true, versions: reply.versions } : unexpected(reply);
  }

  async #send(request: InstallerRequest): Promise<PackageHostReply> {
    const host = this.#host ?? this.#start();
    await this.#ready;
    const id = this.#nextId++;
    return new Promise((resolve) => {
      this.#pending.set(id, resolve);
      const message: PackageHostMessage = { ...request, id };
      host.postMessage(message);
    });
  }

  /**
   * Quitting does not wait for an install in progress: the next install
   * repairs a half-written node_modules (arborist rebuilds it from the lock).
   */
  stop(): void {
    this.#host?.kill();
    this.#host = undefined;
  }

  #start(): UtilityProcess {
    const host = utilityProcess.fork(packageHostPath, [], { serviceName: 'iskorka-package-host' });
    this.#ready = this.#environment().then((environment) => {
      const settings: PackageHostMessage = {
        type: 'settings',
        settings: {
          storeDirectory: packageStoreDirectory(),
          downloadCacheDirectory: path.join(app.getPath('userData'), DOWNLOAD_CACHE_DIRECTORY),
          registry: {},
          environment,
        },
      };
      host.postMessage(settings);
    });
    host.on('message', (reply: PackageHostReply) => {
      const settle = this.#pending.get(reply.id);
      this.#pending.delete(reply.id);
      settle?.(reply);
    });
    host.once('exit', (code) => {
      if (this.#host === host) this.#host = undefined;
      for (const [id, settle] of this.#pending) {
        settle({ type: 'failed', id, error: { code: 'EINSTALLEREXIT', message: `The installer stopped (exit code ${code}). Try again.` } });
      }
      this.#pending.clear();
    });
    this.#host = host;
    return host;
  }
}
