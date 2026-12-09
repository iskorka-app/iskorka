import { mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';

import { BrowserDepsError, bareImportsOf, bundleBrowserDeps } from '../src/packages/browser-deps.ts';
import type { BrowserDepsOptions } from '../src/packages/browser-deps.ts';

let root: string | undefined;

afterEach(() => {
  if (root) rmSync(root, { recursive: true, force: true });
  root = undefined;
});

/** A package store, a working folder and a bundle cache, with packages written as files. */
function setup(): BrowserDepsOptions & { addPackage: (name: string, files: Record<string, string>, where?: 'store' | 'working') => void } {
  root = mkdtempSync(path.join(os.tmpdir(), 'iskorka-browser-deps-'));
  const options = {
    workingDirectory: path.join(root, 'work'),
    packageStoreDirectory: path.join(root, 'store'),
    cacheDirectory: path.join(root, 'cache'),
  };
  mkdirSync(options.workingDirectory, { recursive: true });
  return {
    ...options,
    addPackage(name, files, where = 'store') {
      const folder = path.join(where === 'store' ? options.packageStoreDirectory : options.workingDirectory, 'node_modules', name);
      for (const [file, content] of Object.entries(files)) {
        mkdirSync(path.dirname(path.join(folder, file)), { recursive: true });
        writeFileSync(path.join(folder, file), content);
      }
    },
  };
}

const manifest = (name: string, extra: Record<string, unknown> = {}): string => JSON.stringify({ name, version: '1.0.0', ...extra });

async function importBundle(options: BrowserDepsOptions, folder: string, file: string): Promise<Record<string, unknown>> {
  return import(pathToFileURL(path.join(options.cacheDirectory, folder, file)).href) as Promise<Record<string, unknown>>;
}

describe('bareImportsOf', () => {
  it('should list static, re-exported and literal dynamic bare imports once, without files and URLs', () => {
    const code = [
      "import React from 'react'",
      "import { jsx } from 'react/jsx-runtime'",
      "export { chunk } from 'lodash-es'",
      "import local from './local.ts'",
      "import remote from 'https://esm.sh/x'",
      "const lazy = await import('dayjs')",
      'const computed = await import(name)',
      "import again from 'react'",
      "import fs from 'node:fs'",
    ].join('\n');
    expect(bareImportsOf(code)).toEqual(['react', 'react/jsx-runtime', 'node:fs', 'lodash-es', 'dayjs']);
  });
});

// Packages of a Browser draft, bundled for the page.
describe('bundleBrowserDeps', () => {
  it('should bundle an ES module package with its default and named exports', async () => {
    const options = setup();
    options.addPackage('esm-pkg', { 'package.json': manifest('esm-pkg', { type: 'module', exports: './index.js' }), 'index.js': 'export const add = (a, b) => a + b;\nexport default "esm default";' });
    const deps = await bundleBrowserDeps(['esm-pkg'], options);
    const loaded = await importBundle(options, deps.folder, deps.files['esm-pkg'] ?? '');
    expect([loaded.default, (loaded.add as (a: number, b: number) => number)(2, 3)]).toEqual(['esm default', 5]);
  });

  it('should give a CommonJS package its named exports, through a re-export, and the module as default', async () => {
    const options = setup();
    options.addPackage('cjs-pkg', {
      'package.json': manifest('cjs-pkg'),
      'index.js': "module.exports = require('./impl.js');",
      'impl.js': "exports.greet = (name) => `hi ${name}`;\nexports.version = 1;",
    });
    const deps = await bundleBrowserDeps(['cjs-pkg'], options);
    const loaded = await importBundle(options, deps.folder, deps.files['cjs-pkg'] ?? '');
    expect((loaded.greet as (name: string) => string)('ann')).toBe('hi ann');
    expect(loaded.default).toMatchObject({ version: 1 });
  });

  it('should share one instance of a dependency between two entries', async () => {
    const options = setup();
    options.addPackage('state-core', { 'package.json': manifest('state-core'), 'index.js': 'let count = 0;\nexports.bump = () => ++count;' });
    options.addPackage('uses-a', { 'package.json': manifest('uses-a'), 'index.js': "exports.bumpA = () => require('state-core').bump();" });
    options.addPackage('uses-b', { 'package.json': manifest('uses-b'), 'index.js': "exports.bumpB = () => require('state-core').bump();" });
    const deps = await bundleBrowserDeps(['uses-a', 'uses-b'], options);
    const a = await importBundle(options, deps.folder, deps.files['uses-a'] ?? '');
    const b = await importBundle(options, deps.folder, deps.files['uses-b'] ?? '');
    expect([(a.bumpA as () => number)(), (b.bumpB as () => number)()]).toEqual([1, 2]);
  });

  it('should keep class names that bundling would rename', async () => {
    const options = setup();
    // Two modules of one package each declare a Widget; in one bundle scope esbuild renames one of them.
    options.addPackage('widgets', {
      'package.json': manifest('widgets', { type: 'module' }),
      'base.js': 'export class Widget {}',
      'index.js': "import { Widget as Base } from './base.js';\nexport class Widget extends Base {}",
    });
    const deps = await bundleBrowserDeps(['widgets'], options);
    const { Widget } = (await importBundle(options, deps.folder, deps.files.widgets ?? '')) as { Widget: { name: string } };
    expect([Widget.name, (Object.getPrototypeOf(Widget) as { name: string }).name]).toEqual(['Widget', 'Widget']);
  });

  it('should take a package from node_modules of the working folder before the store', async () => {
    const options = setup();
    options.addPackage('picked', { 'package.json': manifest('picked'), 'index.js': "module.exports = 'from the store';" });
    options.addPackage('picked', { 'package.json': manifest('picked'), 'index.js': "module.exports = 'from the working folder';" }, 'working');
    const deps = await bundleBrowserDeps(['picked'], options);
    expect((await importBundle(options, deps.folder, deps.files.picked ?? '')).default).toBe('from the working folder');
  });

  it('should build once for the same packages and anew after a reinstall', async () => {
    const options = setup();
    options.addPackage('cached', { 'package.json': manifest('cached'), 'index.js': 'module.exports = 1;' });
    const first = await bundleBrowserDeps(['cached'], options);
    const builtAt = statSync(path.join(options.cacheDirectory, first.folder)).mtimeMs;
    const again = await bundleBrowserDeps(['cached'], options);
    expect(again.folder).toBe(first.folder);
    expect(statSync(path.join(options.cacheDirectory, again.folder)).mtimeMs).toBe(builtAt);
    options.addPackage('cached', { 'package.json': manifest('cached', { version: '2.0.0' }), 'index.js': 'module.exports = 2;' });
    const reinstalled = await bundleBrowserDeps(['cached'], options);
    expect(reinstalled.folder).not.toBe(first.folder);
    expect((await importBundle(options, reinstalled.folder, reinstalled.files.cached ?? '')).default).toBe(2);
  });

  it('should name a missing package and a Node module the way the user can act on', async () => {
    const options = setup();
    await expect(bundleBrowserDeps(['nowhere/sub'], options)).rejects.toThrow(new BrowserDepsError("Cannot find package 'nowhere'. Install it in the Packages panel.", 'nowhere/sub'));
    await expect(bundleBrowserDeps(['node:fs'], options)).rejects.toMatchObject({ specifier: 'node:fs', message: expect.stringContaining('Browser + Node') });
  });
});
