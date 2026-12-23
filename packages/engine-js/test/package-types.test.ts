import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { hasOwnTypes, readPackageTypes } from '../src/packages/package-types.ts';

let root: string | undefined;

afterEach(() => {
  if (root) rmSync(root, { recursive: true, force: true });
  root = undefined;
});

function write(file: string, content: string): void {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, content);
}

/** A node_modules folder with packages: name → package.json fields and files. */
function nodeModules(packages: Record<string, { manifest?: object; files?: Record<string, string> }>): string {
  root ??= mkdtempSync(path.join(os.tmpdir(), 'iskorka-types-'));
  const directory = mkdtempSync(path.join(root, 'node_modules-'));
  for (const [name, { manifest = {}, files = {} }] of Object.entries(packages)) {
    write(path.join(directory, name, 'package.json'), JSON.stringify({ name, version: '1.0.0', ...manifest }));
    for (const [file, content] of Object.entries(files)) write(path.join(directory, name, file), content);
  }
  return directory;
}

describe('hasOwnTypes', () => {
  it.each([
    ['a types field', { manifest: { types: 'lib/index.d.ts' } }],
    ['a typings field', { manifest: { typings: 'index.d.ts' } }],
    ['a types condition in exports', { manifest: { exports: { '.': { types: './x.d.ts', default: './x.js' } } } }],
    ['an index.d.ts', { files: { 'index.d.ts': '' } }],
  ])('should see typings in %s', async (_where, contents) => {
    expect(await hasOwnTypes(path.join(nodeModules({ pkg: contents }), 'pkg'))).toBe(true);
  });

  it('should see none in a plain JavaScript package', async () => {
    expect(await hasOwnTypes(path.join(nodeModules({ pkg: { files: { 'index.js': '' } } }), 'pkg'))).toBe(false);
  });
});

describe('readPackageTypes', () => {
  it('should read the @types package of an untyped package with the @types it depends on', async () => {
    const store = nodeModules({
      'lodash-es': { files: { 'index.js': '' } },
      '@types/lodash-es': { manifest: { dependencies: { '@types/lodash': '*' } }, files: { 'index.d.ts': "export { chunk } from 'lodash';\n" } },
      '@types/lodash': { files: { 'index.d.ts': 'export declare function chunk<T>(list: T[], size: number): T[][];\n', 'common/array.d.ts': '' } },
      unrelated: { files: { 'index.d.ts': '' } },
    });
    const types = await readPackageTypes([store], 'lodash-es/chunk');
    expect(types.status).toBe('typed');
    expect(Object.keys(types.status === 'typed' ? types.files : {}).sort()).toEqual([
      'file:///node_modules/@types/lodash-es/index.d.ts',
      'file:///node_modules/@types/lodash-es/package.json',
      'file:///node_modules/@types/lodash/common/array.d.ts',
      'file:///node_modules/@types/lodash/index.d.ts',
      'file:///node_modules/@types/lodash/package.json',
    ]);
  });

  it('should read a package with its own typings and skip folders for old TypeScript', async () => {
    const store = nodeModules({ dayjs: { manifest: { types: 'index.d.ts' }, files: { 'index.d.ts': 'export {};\n', 'ts4.8/index.d.ts': '', 'index.js': '' } } });
    const types = await readPackageTypes([store], 'dayjs');
    expect(Object.keys(types.status === 'typed' ? types.files : {}).sort()).toEqual(['file:///node_modules/dayjs/index.d.ts', 'file:///node_modules/dayjs/package.json']);
  });

  it('should tell an installed package without typings from a missing one', async () => {
    const store = nodeModules({ plain: { files: { 'index.js': '' } } });
    expect(await readPackageTypes([store], 'plain')).toEqual({ status: 'untyped' });
    expect(await readPackageTypes([store], 'nowhere')).toEqual({ status: 'missing' });
  });

  it('should not call a Node module missing, and prefer an installed package of its name', async () => {
    const store = nodeModules({ events: { manifest: { types: 'index.d.ts' }, files: { 'index.d.ts': 'export {};\n' } } });
    expect(await readPackageTypes([store], 'fs/promises')).toEqual({ status: 'untyped' });
    expect(await readPackageTypes([store], 'events')).toMatchObject({ status: 'typed' });
  });

  it('should take the package from the first folder that has it', async () => {
    const store = nodeModules({});
    const project = nodeModules({ local: { files: { 'index.d.ts': 'export {};\n' } } });
    expect((await readPackageTypes([store, project], 'local')).status).toBe('typed');
  });
});
