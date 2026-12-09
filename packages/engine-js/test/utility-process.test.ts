import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import electronPath from 'electron';
import { afterEach, describe, expect, it } from 'vitest';

import { toPlain } from './helpers/plain-value.ts';
import { createTabFixture } from './helpers/tab-fixture.ts';
import type { TabFixture } from './helpers/tab-fixture.ts';

// fileURLToPath, not .pathname: on Windows that is /D:/… and Electron cannot find the app.
const MAIN_PATH = fileURLToPath(new URL('./fixtures/electron-main.mjs', import.meta.url));
const REPORT_PREFIX = 'SMOKE_REPORT ';
const SPAWN_TIMEOUT_MS = 30000;
const needsDisplay = process.platform === 'linux' && !process.env.DISPLAY;

let fixture: TabFixture | undefined;

afterEach(() => {
  fixture?.cleanup();
  fixture = undefined;
});

describe('run inside utilityProcess and worker_thread', () => {
  it.skipIf(needsDisplay)('should run tab code with local, store and CommonJS imports', () => {
    fixture = createTabFixture('commonjs');
    const request = {
      workingDirectory: fixture.workingDirectory,
      packageStoreDirectory: fixture.packageStoreDirectory,
      source: [
        "import { localValue } from './local.ts';",
        "import storeOnly from 'store-only-pkg';",
        "const cjs = require('cjs-pkg');",
        'await Promise.resolve();',
        'export const result = { localValue, storeOnly, cjs: cjs.kind, cwd: process.cwd() };',
      ].join('\n'),
    };
    const env: NodeJS.ProcessEnv = { ...process.env, ISKORKA_SMOKE_REQUEST: JSON.stringify(request) };
    delete env.ELECTRON_RUN_AS_NODE;

    const child = spawnSync(electronPath as unknown as string, [MAIN_PATH], { env, encoding: 'utf8', timeout: SPAWN_TIMEOUT_MS });
    const line = child.stdout.split('\n').find((candidate) => candidate.startsWith(REPORT_PREFIX));

    expect(line, child.stderr).toBeDefined();
    const report = JSON.parse((line as string).slice(REPORT_PREFIX.length));
    expect(report).toMatchObject({ status: 'ok', hostCwd: fixture.workingDirectory, hostNode: process.versions.node });
    expect(toPlain(report.result)).toEqual({ localValue: 41, storeOnly: 'store-only', cjs: 'commonjs', cwd: fixture.workingDirectory });
  });
});
