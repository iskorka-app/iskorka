import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createPerfRecorder, finishPerfRun, platformKey } from '../src/index.ts';

let root: string | undefined;

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  if (root) rmSync(root, { recursive: true, force: true });
  root = undefined;
});

describe('baseline update', () => {
  it('should update the metrics of the run and keep the others', () => {
    root = mkdtempSync(path.join(os.tmpdir(), 'perf-kit-baseline-'));
    const baselinePath = path.join(root, 'perf-baseline.json');
    writeFileSync(baselinePath, JSON.stringify({ [platformKey()]: { 'not in this run': 40, 'in this run': 10 } }));
    const options = { suite: 'test', baselinePath, repositoryRoot: root };
    createPerfRecorder(options, 'run-1')({ name: 'in this run', unit: 'ms', samples: [12, 12, 12] });
    vi.stubEnv('PERF_UPDATE_BASELINE', '1');
    vi.spyOn(console, 'info').mockImplementation(() => undefined);

    finishPerfRun(options, 'run-1', new Date().toISOString());

    expect(JSON.parse(readFileSync(baselinePath, 'utf8'))).toEqual({ [platformKey()]: { 'not in this run': 40, 'in this run': 12 } });
  });
});
