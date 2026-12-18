import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import electronPath from 'electron';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import { describeInstallError } from '../src/packages/install-errors.ts';
import { loadNpmConfig } from '../src/packages/npm-config.ts';
import { createPackageHost } from '../src/packages/package-host.ts';
import { installPackages, listInstalledPackages, removePackages } from '../src/packages/package-store.ts';
import { packageVersions, searchPackages } from '../src/packages/registry-search.ts';
import type { PackageStoreLocation } from '../src/packages/package-store.ts';
import { startLocalRegistry } from './helpers/local-registry.ts';
import type { FixturePackage, LocalRegistry } from './helpers/local-registry.ts';
import { runInWorker } from './helpers/tab-fixture.ts';

// Contract of the package store: arborist and pacote
// install into it under Electron's own Node, and a run of any tab finds what
// was installed. Packages come from a registry on 127.0.0.1.

const FIXTURES: FixturePackage[] = [
  {
    name: 'esm-chunk',
    version: '4.0.0',
    manifest: { type: 'module', exports: './index.js', description: 'Split a list into chunks' },
    files: { 'index.js': 'export function chunk(list, size) { const out = []; for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size)); return out; }\n' },
  },
  {
    name: 'cjs-day',
    version: '1.11.0',
    manifest: { main: 'index.js', dependencies: { 'cjs-helper': '^1.0.0' } },
    files: { 'index.js': "const helper = require('cjs-helper');\nmodule.exports = function day() { return 'day with ' + helper; };\n" },
  },
  { name: 'cjs-helper', version: '1.0.0', manifest: { main: 'index.js' }, files: { 'index.js': "module.exports = 'helper 1.0.0';\n" } },
  { name: 'cjs-helper', version: '1.1.0', manifest: { main: 'index.js' }, files: { 'index.js': "module.exports = 'helper 1.1.0';\n" } },
  {
    name: '@fixture/scoped',
    version: '2.0.0',
    manifest: { type: 'module', exports: './index.js' },
    files: { 'index.js': "export const where = 'scoped';\n" },
  },
  {
    name: 'dual-format',
    version: '3.0.0',
    manifest: {
      exports: { '.': { types: './index.d.ts', import: './index.mjs', require: './index.cjs' }, './extra': './extra.mjs', './package.json': './package.json' },
    },
    files: {
      'index.mjs': "export const format = 'esm';\n",
      'index.cjs': "exports.format = 'cjs';\n",
      'extra.mjs': "export const extra = 'subpath';\n",
      'index.d.ts': 'export declare const format: string;\n',
    },
  },
  { name: 'esm-untyped', version: '1.0.0', manifest: { type: 'module', exports: './index.js' }, files: { 'index.js': 'export const untyped = 1;\n' } },
  { name: '@types/esm-untyped', version: '1.0.0', manifest: { types: 'index.d.ts' }, files: { 'index.d.ts': 'export declare const untyped: number;\n' } },
  {
    name: 'scripted',
    version: '1.0.0',
    manifest: { main: 'index.js', scripts: { postinstall: "node -e \"require('fs').writeFileSync('postinstall-ran', '')\"" } },
    files: { 'index.js': "module.exports = 'scripted';\n" },
  },
];

let registry: LocalRegistry;
let root: string | undefined;

beforeAll(async () => {
  registry = await startLocalRegistry(FIXTURES);
});

afterAll(async () => {
  await registry.close();
});

afterEach(() => {
  if (root) rmSync(root, { recursive: true, force: true });
  root = undefined;
});

/** An empty store, its download cache and a tab working directory. */
function setUp(): PackageStoreLocation & { workingDirectory: string } {
  root = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'iskorka-store-')));
  const workingDirectory = path.join(root, 'tab');
  mkdirSync(workingDirectory);
  return { storeDirectory: path.join(root, 'package-store'), downloadCacheDirectory: path.join(root, 'download-cache'), workingDirectory };
}

function run(location: PackageStoreLocation & { workingDirectory: string }, source: string) {
  return runInWorker({ workingDirectory: location.workingDirectory, packageStoreDirectory: location.storeDirectory, source });
}

describe('package store', () => {
  it('should install an ESM package that the next run imports', async () => {
    const location = setUp();
    const installed = await installPackages(location, ['esm-chunk'], { registry: registry.url });
    expect(installed).toEqual([{ name: 'esm-chunk', range: '^4.0.0', version: '4.0.0', hasInstallScript: false }]);
    const report = await run(location, "import { chunk } from 'esm-chunk';\nexport const result = chunk([1, 2, 3, 4], 2);\n");
    expect(report).toMatchObject({ status: 'ok', result: [[1, 2], [3, 4]] });
  });

  it('should install a CommonJS package with its dependency and list only the installed package', async () => {
    const location = setUp();
    const installed = await installPackages(location, ['cjs-day@1'], { registry: registry.url });
    expect(installed).toEqual([{ name: 'cjs-day', range: '^1.11.0', version: '1.11.0', hasInstallScript: false }]);
    expect(existsSync(path.join(location.storeDirectory, 'node_modules', 'cjs-helper'))).toBe(true);
    const report = await run(location, "const day = require('cjs-day');\nexport const result = day();\n");
    expect(report).toMatchObject({ status: 'ok', result: 'day with helper 1.1.0' });
  });

  it('should install a scoped package', async () => {
    const location = setUp();
    await installPackages(location, ['@fixture/scoped'], { registry: registry.url });
    const report = await run(location, "import { where } from '@fixture/scoped';\nexport const result = where;\n");
    expect(report).toMatchObject({ status: 'ok', result: 'scoped' });
  });

  it('should pick the import or require entry of a package with conditional exports, and its subpaths', async () => {
    const location = setUp();
    await installPackages(location, ['dual-format'], { registry: registry.url });
    const report = await run(
      location,
      "import { format } from 'dual-format';\nimport { extra } from 'dual-format/extra';\nexport const result = [format, require('dual-format').format, extra];\n",
    );
    expect(report).toMatchObject({ status: 'ok', result: ['esm', 'cjs', 'subpath'] });
  });

  it('should remove a package with the dependencies nothing else needs', async () => {
    const location = setUp();
    await installPackages(location, ['cjs-day', 'esm-chunk'], { registry: registry.url });
    const left = await removePackages(location, ['cjs-day'], { registry: registry.url });
    expect(left.map((installed) => installed.name)).toEqual(['esm-chunk']);
    expect(existsSync(path.join(location.storeDirectory, 'node_modules', 'cjs-helper'))).toBe(false);
    const report = await run(location, "const day = require('cjs-day');\nexport const result = day();\n");
    expect(report).toMatchObject({ status: 'error', code: 'MODULE_NOT_FOUND' });
  });

  it('should install again from the download cache without the registry', async () => {
    const location = setUp();
    await installPackages(location, ['cjs-day'], { registry: registry.url });
    const served = registry.requests.length;
    const fresh = { ...location, storeDirectory: path.join(root ?? '', 'fresh-store') };
    // Cached responses are keyed by URL, so the registry stays the same; offline never asks it.
    const installed = await installPackages(fresh, ['cjs-day'], { registry: registry.url, offline: true });
    expect(installed.map((entry) => entry.version)).toEqual(['1.11.0']);
    expect(registry.requests.length).toBe(served);
    const report = await run(fresh, "export const result = require('cjs-day')();\n");
    expect(report).toMatchObject({ status: 'ok', result: 'day with helper 1.1.0' });
  });

  it('should not run install scripts and should mark the package that has them', async () => {
    const location = setUp();
    const installed = await installPackages(location, ['scripted'], { registry: registry.url });
    expect(installed).toEqual([{ name: 'scripted', range: '^1.0.0', version: '1.0.0', hasInstallScript: true }]);
    expect(existsSync(path.join(location.storeDirectory, 'node_modules', 'scripted', 'postinstall-ran'))).toBe(false);
  });

  it('should save an exact version as is and a range with npm\'s caret', async () => {
    const location = setUp();
    const installed = await installPackages(location, ['cjs-helper@1.0.0', 'esm-chunk@4'], { registry: registry.url });
    expect(installed.map(({ name, range, version }) => ({ name, range, version }))).toEqual([
      { name: 'cjs-helper', range: '1.0.0', version: '1.0.0' },
      { name: 'esm-chunk', range: '^4.0.0', version: '4.0.0' },
    ]);
  });

  it('should keep the lockfile right when the store path goes through a symlink', async () => {
    const location = setUp();
    // The link lives outside the store's folder: a link into its own parent
    // would send the cleanup round in circles on Windows. A junction there
    // needs no admin rights; elsewhere the type is ignored.
    const linkHome = mkdtempSync(path.join(os.tmpdir(), 'iskorka-link-'));
    const linked = path.join(linkHome, 'linked');
    symlinkSync(root ?? '', linked, 'junction');
    try {
      const throughLink = { storeDirectory: path.join(linked, 'package-store'), downloadCacheDirectory: path.join(linked, 'download-cache') };
      const installed = await installPackages(throughLink, ['esm-chunk'], { registry: registry.url });
      expect(installed.map(({ name, version }) => ({ name, version }))).toEqual([{ name: 'esm-chunk', version: '4.0.0' }]);
      const lockfile = JSON.parse(readFileSync(path.join(location.storeDirectory, 'package-lock.json'), 'utf8')) as { packages: Record<string, unknown> };
      expect(Object.keys(lockfile.packages)).toEqual(['', 'node_modules/esm-chunk']);
    } finally {
      unlinkSync(linked);
      rmSync(linkHome, { recursive: true, force: true });
    }
  });

  it('should install the @types package of a package without typings, and remove it with that package', async () => {
    const location = setUp();
    const installed = await installPackages(location, ['esm-untyped'], { registry: registry.url });
    expect(installed.map(({ name, typesFor }) => ({ name, typesFor }))).toEqual([
      { name: '@types/esm-untyped', typesFor: 'esm-untyped' },
      { name: 'esm-untyped', typesFor: undefined },
    ]);
    expect(await removePackages(location, ['esm-untyped'], { registry: registry.url })).toEqual([]);
  });

  it('should not look for @types of a package that ships its typings', async () => {
    const location = setUp();
    const installed = await installPackages(location, ['dual-format'], { registry: registry.url });
    expect(installed.map((entry) => entry.name)).toEqual(['dual-format']);
    expect(registry.requests).not.toContain('/@types/dual-format');
  });

  it('should leave no empty scope folder after removing its last package', async () => {
    const location = setUp();
    await installPackages(location, ['@fixture/scoped'], { registry: registry.url });
    await removePackages(location, ['@fixture/scoped'], { registry: registry.url });
    expect(existsSync(path.join(location.storeDirectory, 'node_modules', '@fixture'))).toBe(false);
  });
});

/** The error of an install, as the user would read it. */
async function installError(specs: string[], options: Parameters<typeof installPackages>[2]) {
  const location = setUp();
  const error: unknown = await installPackages(location, specs, options).then(
    () => undefined,
    (thrown: unknown) => thrown,
  );
  expect(await listInstalledPackages(location.storeDirectory)).toEqual([]);
  return describeInstallError(error);
}

describe('install errors', () => {
  it('should name a package the registry does not have', async () => {
    expect(await installError(['no-such-package'], { registry: registry.url })).toEqual({
      code: 'E404',
      message: 'No package named no-such-package in the registry.',
    });
  });

  it('should name the version that does not exist', async () => {
    expect(await installError(['cjs-helper@^9.0.0'], { registry: registry.url })).toEqual({
      code: 'ETARGET',
      message: 'No version of cjs-helper matches ^9.0.0.',
    });
  });

  it('should say the registry cannot be reached', async () => {
    expect(await installError(['esm-chunk'], { registry: 'http://127.0.0.1:9/', fetchRetries: 0 })).toEqual({
      code: 'ECONNREFUSED',
      message: 'Could not reach 127.0.0.1:9 (ECONNREFUSED). Check the network or the proxy.',
    });
  });

  it('should say what is missing offline', async () => {
    expect(await installError(['esm-chunk'], { registry: registry.url, offline: true })).toEqual({
      code: 'ENOTCACHED',
      message: 'Not in the download cache, and the network is off.',
    });
  });

  it('should refuse a spec that is not from the registry before any download', async () => {
    const served = registry.requests.length;
    expect(await installError(['file:../secrets'], { registry: registry.url })).toMatchObject({ code: 'EINVALIDSPEC' });
    expect(registry.requests.length).toBe(served);
  });
});

// fileURLToPath, not .pathname: on Windows that is /D:/… and Electron cannot find the app.
const MAIN_PATH = fileURLToPath(new URL('./fixtures/electron-main.mjs', import.meta.url));
const REPORT_PREFIX = 'SMOKE_REPORT ';
const needsDisplay = process.platform === 'linux' && !process.env.DISPLAY;
/** Electron's start plus four requests. */
const UTILITY_TEST_TIMEOUT_MS = 30_000;

/** Starts Electron's main process, which forks the package host; async, so the registry here keeps serving. */
function installInUtilityProcess(request: object): Promise<{ report: unknown; stderr: string }> {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    ISKORKA_SMOKE_REQUEST: JSON.stringify(request),
    ISKORKA_SMOKE_HOST: './package-host.mjs',
  };
  delete env.ELECTRON_RUN_AS_NODE;
  return new Promise((resolve) => {
    const child = spawn(electronPath as unknown as string, [MAIN_PATH], { env });
    // Never outlive the test, whatever the child is stuck on.
    const killer = setTimeout(() => child.kill('SIGKILL'), UTILITY_TEST_TIMEOUT_MS);
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk: Buffer) => (stdout += chunk));
    child.stderr.on('data', (chunk: Buffer) => (stderr += chunk));
    child.on('exit', () => {
      clearTimeout(killer);
      const line = stdout.split('\n').find((candidate) => candidate.startsWith(REPORT_PREFIX));
      resolve({ report: line ? JSON.parse(line.slice(REPORT_PREFIX.length)) : undefined, stderr });
    });
  });
}

describe('package host in utilityProcess', () => {
  it.skipIf(needsDisplay)("should install, list and remove with Electron's own Node, no system Node needed", { timeout: UTILITY_TEST_TIMEOUT_MS }, async () => {
    const location = setUp();
    const settings = { storeDirectory: location.storeDirectory, downloadCacheDirectory: location.downloadCacheDirectory, registry: { registry: registry.url }, environment: {} };
    const requests = [
      { type: 'install', id: 1, specs: ['cjs-day'] },
      { type: 'list', id: 2 },
      { type: 'install', id: 3, specs: ['no-such-package'] },
      { type: 'remove', id: 4, names: ['cjs-day'] },
    ];
    const { report, stderr } = await installInUtilityProcess({ settings, requests });
    expect(report, stderr).toMatchObject({
      node: process.versions.node,
      electron: process.versions.electron,
      replies: [
        { type: 'done', id: 1, installed: [{ name: 'cjs-day', version: '1.11.0' }] },
        { type: 'done', id: 2, installed: [{ name: 'cjs-day' }] },
        { type: 'failed', id: 3, error: { code: 'E404' } },
        { type: 'done', id: 4, installed: [] },
      ],
    });
  });
});

describe('registry search', () => {
  it('should find packages by name and description', async () => {
    const location = setUp();
    expect(await searchPackages('chunks', location, { registry: registry.url })).toEqual([{ name: 'esm-chunk', version: '4.0.0', description: 'Split a list into chunks' }]);
    expect((await searchPackages('cjs', location, { registry: registry.url })).map((found) => found.name)).toEqual(['cjs-day', 'cjs-helper']);
  });

  it('should list the versions of a package, newest first, with its tags', async () => {
    const location = setUp();
    expect(await packageVersions('cjs-helper', location, { registry: registry.url })).toEqual({
      name: 'cjs-helper',
      tags: { latest: '1.1.0' },
      versions: ['1.1.0', '1.0.0'],
    });
  });

  it('should list every version of a package, so an old one can be picked too', async () => {
    const releases = Array.from({ length: 120 }, (_, minor): FixturePackage => ({ name: 'many', version: `1.${minor}.0`, files: { 'index.js': '' } }));
    const manyRegistry = await startLocalRegistry(releases);
    try {
      const { versions } = await packageVersions('many', setUp(), { registry: manyRegistry.url });
      expect(versions).toHaveLength(120);
      expect(versions.at(-1)).toBe('1.0.0');
    } finally {
      await manyRegistry.close();
    }
  });
});

describe('npm settings and the network', () => {
  /** npm's options from the store's .npmrc, as the installer process reads them; never the real user's. */
  async function npmOptions(location: PackageStoreLocation, npmrc: string, env: NodeJS.ProcessEnv = {}) {
    mkdirSync(location.storeDirectory, { recursive: true });
    writeFileSync(path.join(location.storeDirectory, '.npmrc'), npmrc);
    return loadNpmConfig(location.storeDirectory, { HOME: root, npm_config_userconfig: path.join(root ?? '', 'none.npmrc'), ...env });
  }

  it('should install from a private registry with the token from .npmrc, and name the refusal without it', async () => {
    const privateRegistry = await startLocalRegistry([FIXTURES[0] as FixturePackage], { token: 'secret-token' });
    try {
      const host = new URL(privateRegistry.url).host;
      const withToken = setUp();
      const options = await npmOptions(withToken, `registry=${privateRegistry.url}\n//${host}/:_authToken=\${PRIVATE_TOKEN}\n`, { PRIVATE_TOKEN: 'secret-token' });
      expect((await installPackages(withToken, ['esm-chunk'], options)).map((entry) => entry.name)).toEqual(['esm-chunk']);

      rmSync(root ?? '', { recursive: true, force: true });
      const withoutToken = setUp();
      const error = await installPackages(withoutToken, ['esm-chunk'], await npmOptions(withoutToken, `registry=${privateRegistry.url}\n`)).catch((thrown: unknown) => thrown);
      const described = describeInstallError(error);
      expect(described).toEqual({ code: 'E401', message: `${host} refused access (401). Check the registry token.` });
    } finally {
      await privateRegistry.close();
    }
  });

  it('should take a scoped package from the registry .npmrc names for its scope', async () => {
    const scopedRegistry = await startLocalRegistry([{ name: '@private/only-here', version: '1.0.0', manifest: { main: 'index.js' }, files: { 'index.js': "module.exports = 'private';\n" } }]);
    try {
      const location = setUp();
      const options = await npmOptions(location, `registry=${registry.url}\n@private:registry=${scopedRegistry.url}\n`);
      const installed = await installPackages(location, ['@private/only-here', 'esm-chunk'], options);
      expect(installed.map((entry) => entry.name)).toEqual(['@private/only-here', 'esm-chunk']);
      expect(scopedRegistry.requests).toContain('/@private/only-here');
    } finally {
      await scopedRegistry.close();
    }
  });

  it('should install again from the download cache when the registry cannot be reached', async () => {
    const going = await startLocalRegistry(FIXTURES.filter((fixture) => fixture.name.startsWith('cjs-')));
    const location = setUp();
    const options = { registry: going.url, fetchRetries: 0 };
    await installPackages(location, ['cjs-day'], options);
    await removePackages(location, ['cjs-day'], options);
    await going.close();
    const installed = await installPackages(location, ['cjs-day'], options);
    expect(installed.map((entry) => entry.version)).toEqual(['1.11.0']);
    const report = await run({ ...location, workingDirectory: path.join(root ?? '', 'tab') }, "export const result = require('cjs-day')();\n");
    expect(report).toMatchObject({ status: 'ok', result: 'day with helper 1.1.0' });
  });

  it('should say the registry cannot be reached when the download cache lacks the package too', async () => {
    const location = setUp();
    const error = await installPackages(location, ['esm-chunk'], { registry: 'http://127.0.0.1:9/', fetchRetries: 0 }).catch((thrown: unknown) => thrown);
    expect(describeInstallError(error)).toMatchObject({ code: 'ECONNREFUSED' });
  });
});

describe('package host', () => {
  it('should go straight to the download cache when told the system is offline', async () => {
    const location = setUp();
    const host = createPackageHost({ ...location, registry: { registry: registry.url }, environment: {} });
    const served = registry.requests.length;
    const reply = await host.handle({ type: 'install', id: 1, specs: ['esm-chunk'] }, { offline: true });
    expect(reply).toEqual({ type: 'failed', id: 1, error: { code: 'ENOTCACHED', message: 'Not in the download cache, and the network is off.' } });
    expect(registry.requests.length).toBe(served);
  });
});
