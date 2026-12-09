import { existsSync, readFileSync } from 'node:fs';
import { createRequire, registerHooks } from 'node:module';
import type { LoadFnOutput, LoadHookContext, ResolveFnOutput, ResolveHookContext } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { packageNameOf } from '../packages/package-names.ts';
import { transpileToModule } from './transpile.ts';

export interface TabModuleHooksOptions {
  /** Folder that relative imports and the first node_modules lookup start from. */
  workingDirectory: string;
  /** Folder whose node_modules holds the package store, the fallback for bare imports. */
  packageStoreDirectory: string;
  /** Virtual URL of the tab code; no file exists there. */
  entryUrl: string;
  /** Instrumented ES module served for entryUrl as is. */
  entryCode: string;
}

const TRANSPILED_EXTENSIONS = /\.(?:ts|tsx|mts|jsx)$/;
const MODULE_NOT_FOUND_CODES = new Set(['ERR_MODULE_NOT_FOUND', 'MODULE_NOT_FOUND']);
const URL_SCHEME = /^[a-z][a-z0-9+.-]*:/i;

function isBareSpecifier(specifier: string): boolean {
  return !specifier.startsWith('.') && !specifier.startsWith('/') && !URL_SCHEME.test(specifier);
}

function isModuleNotFound(error: unknown): boolean {
  return error instanceof Error && MODULE_NOT_FOUND_CODES.has((error as NodeJS.ErrnoException).code ?? '');
}

// A package that is neither in the package store nor in a node_modules above
// the working directory. Node would name the package store as the importer;
// this names the package and where to get it. The code stays Node's, and
// `specifier` lets the run put the error on the line that imports it.
export class MissingPackageError extends Error {
  readonly code: string;
  readonly specifier: string;

  constructor(specifier: string, code: string) {
    super(`Cannot find package '${packageNameOf(specifier)}'. Install it in the Packages panel.`);
    this.name = 'Error';
    this.code = code;
    this.specifier = specifier;
  }
}

// Registers synchronous hooks for the current thread. They cover import,
// require and createRequire, so a fresh worker per run gets a clean loader.
export function registerTabModuleHooks(options: TabModuleHooksOptions): void {
  const workingDirectoryUrl = pathToFileURL(options.workingDirectory + path.sep).href;
  const packageStoreParentUrl = pathToFileURL(path.join(options.packageStoreDirectory, 'package.json')).href;
  const requireFromPackageStore = createRequire(packageStoreParentUrl);
  const requireFromWorkingDirectory = createRequire(pathToFileURL(path.join(options.workingDirectory, 'package.json')).href);
  // Only on the error path: every node_modules the tab could take the package from.
  const isPackageAnywhere = (specifier: string): boolean => {
    const name = packageNameOf(specifier);
    const folders = [path.join(options.packageStoreDirectory, 'node_modules'), ...(requireFromWorkingDirectory.resolve.paths(name) ?? [])];
    return folders.some((folder) => existsSync(path.join(folder, name, 'package.json')));
  };

  // Tab files are the user's own sources in the working directory. Their format
  // is forced to ESM: under "type":"commonjs" Node would load .ts as
  // commonjs-typescript and reject the ESM syntax.
  const isTabFile = (url: string): boolean =>
    url.startsWith(workingDirectoryUrl) && !url.includes('/node_modules/') && TRANSPILED_EXTENSIONS.test(url);

  registerHooks({
    resolve(specifier: string, context: ResolveHookContext, nextResolve): ResolveFnOutput {
      if (specifier === options.entryUrl) {
        return { url: options.entryUrl, format: 'module', shortCircuit: true };
      }
      try {
        return nextResolve(specifier, context);
      } catch (error) {
        const alreadyInPackageStore = context.parentURL === packageStoreParentUrl;
        if (alreadyInPackageStore || !isBareSpecifier(specifier) || !isModuleNotFound(error)) throw error;
        try {
          // The CommonJS resolver ignores a replaced parentURL and keeps searching
          // from the real parent module, so require() resolves from the store itself.
          if (context.conditions.includes('require')) {
            return { url: pathToFileURL(requireFromPackageStore.resolve(specifier)).href, shortCircuit: true };
          }
          return nextResolve(specifier, { ...context, parentURL: packageStoreParentUrl });
        } catch (storeError) {
          if (!isModuleNotFound(storeError) || isPackageAnywhere(specifier)) throw storeError;
          throw new MissingPackageError(specifier, (storeError as NodeJS.ErrnoException).code ?? 'ERR_MODULE_NOT_FOUND');
        }
      }
    },
    load(url: string, context: LoadHookContext, nextLoad): LoadFnOutput {
      if (url === options.entryUrl) {
        return { format: 'module', source: options.entryCode, shortCircuit: true };
      }
      if (isTabFile(url)) {
        const filename = fileURLToPath(url);
        return { format: 'module', source: transpileToModule(filename, readFileSync(filename, 'utf8')), shortCircuit: true };
      }
      return nextLoad(url, context);
    },
  });
}
