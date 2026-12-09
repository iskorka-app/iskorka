import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';

import { createTabFixture, importWithDefaultLoader, runInWorker } from './helpers/tab-fixture.ts';
import type { TabFixture, WorkingDirectoryPackageType } from './helpers/tab-fixture.ts';

const PACKAGE_TYPES: WorkingDirectoryPackageType[] = ['commonjs', 'module', 'none'];

let fixture: TabFixture | undefined;

function setUp(packageType: WorkingDirectoryPackageType): TabFixture {
  fixture = createTabFixture(packageType);
  return fixture;
}

function run(tab: TabFixture, source: string) {
  return runInWorker({ workingDirectory: tab.workingDirectory, packageStoreDirectory: tab.packageStoreDirectory, source });
}

afterEach(() => {
  fixture?.cleanup();
  fixture = undefined;
});

describe('module hooks for a run', () => {
  it.each(PACKAGE_TYPES)('should import a local .ts file from a working directory with type %s', async (packageType) => {
    const tab = setUp(packageType);
    const report = await run(tab, "import { localValue } from './local.ts';\nexport const result = localValue + 1;\n");
    expect(report).toMatchObject({ status: 'ok', result: 42 });
  });

  it('should resolve a bare import from the package store', async () => {
    const tab = setUp('none');
    const report = await run(tab, "import value from 'store-only-pkg';\nexport const result = value;\n");
    expect(report).toMatchObject({ status: 'ok', result: 'store-only' });
  });

  it('should prefer node_modules of the working directory over the package store', async () => {
    const tab = setUp('none');
    const report = await run(tab, "import value from 'shadowed-pkg';\nexport const result = value;\n");
    expect(report).toMatchObject({ status: 'ok', result: 'working-directory' });
  });

  it('should require a CommonJS package from the package store', async () => {
    const tab = setUp('commonjs');
    const report = await run(tab, "const cjs = require('cjs-pkg');\nexport const result = cjs.kind;\n");
    expect(report).toMatchObject({ status: 'ok', result: 'commonjs' });
  });

  it('should support top-level await in the tab code', async () => {
    const tab = setUp('none');
    const report = await run(tab, "await new Promise((resolve) => setTimeout(resolve, 10));\nexport const result = 'awaited';\n");
    expect(report).toMatchObject({ status: 'ok', result: 'awaited' });
  });

  it('should compile JSX against a runtime from the package store', async () => {
    const tab = setUp('none');
    const report = await run(tab, "const id = <T,>(value: T): T => value;\nexport const result = id(<b title=\"x\" />);\n");
    expect(report).toMatchObject({ status: 'ok', result: { type: 'b', props: { title: 'x' } } });
  });

  it('should report a package missing from both places to require() without retrying forever', async () => {
    const tab = setUp('none');
    const report = await run(tab, "export const result = require('no-such-package');\n");
    expect(report).toMatchObject({ status: 'error', code: 'MODULE_NOT_FOUND' });
  });

  it('should report a missing package as a module-not-found error', async () => {
    const tab = setUp('none');
    const report = await run(tab, "import 'no-such-package';\n");
    expect(report).toMatchObject({ status: 'error', code: 'ERR_MODULE_NOT_FOUND' });
  });
});

// A package that is nowhere fails before any line runs (static import) or
// deep in the loader (dynamic import). The user should read which package is
// missing and where to get it, on the line that asks for it, not the path of
// the package store.
describe('missing packages', () => {
  const MISSING = "Cannot find package 'no-such-package'. Install it in the Packages panel.";

  it('should name the package on the line of its static import', async () => {
    const report = await run(setUp('none'), "const before = 1;\nimport value from 'no-such-package';\nexport const result = value;\n");
    expect(report).toMatchObject({ status: 'error', code: 'ERR_MODULE_NOT_FOUND', message: MISSING, line: 2 });
  });

  it('should name the package on the line of its require', async () => {
    const report = await run(setUp('commonjs'), "const before = 1;\nconst value = require('no-such-package');\n");
    expect(report).toMatchObject({ status: 'error', code: 'MODULE_NOT_FOUND', message: MISSING, line: 2 });
  });

  it('should name the scoped package of a subpath on the line of its dynamic import', async () => {
    const report = await run(setUp('none'), "const before = 1;\nconst value = await import('@scope/nowhere/sub');\n");
    expect(report).toMatchObject({
      status: 'error',
      code: 'ERR_MODULE_NOT_FOUND',
      message: "Cannot find package '@scope/nowhere'. Install it in the Packages panel.",
      line: 2,
    });
  });

  it("should keep Node's error for a subpath of a package that is there", async () => {
    const report = await run(setUp('none'), "import value from 'store-only-pkg/missing';\nexport const result = value;\n");
    expect(report).toMatchObject({ status: 'error', code: 'ERR_PACKAGE_PATH_NOT_EXPORTED' });
    expect((report as { message: string }).message).not.toContain('Packages panel');
  });
});

// Why the load hook forces ESM for tab files: without it, Node's own loader
// rejects ESM syntax in a .ts file under type commonjs.
describe('default Node loader without our hooks', () => {
  const importLocalTs = (tab: TabFixture) =>
    importWithDefaultLoader(pathToFileURL(path.join(tab.workingDirectory, 'local.ts')).href);

  it('should reject ESM syntax in a .ts file under type commonjs', async () => {
    const report = await importLocalTs(setUp('commonjs'));
    expect(report).toEqual({ status: 'error', name: 'SyntaxError', message: "Unexpected token 'export'" });
  });

  it.each(['module', 'none'] as const)('should load a .ts file under type %s', async (packageType) => {
    const report = await importLocalTs(setUp(packageType));
    expect(report).toMatchObject({ status: 'ok', result: 41 });
  });
});
