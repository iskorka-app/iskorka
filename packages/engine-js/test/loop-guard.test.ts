import { afterEach, describe, expect, it } from 'vitest';

import type { LoopGuard } from '@iskorka/engine-protocol';

import { createTabFixture, runInWorker } from './helpers/tab-fixture.ts';
import type { RunReport, TabFixture } from './helpers/tab-fixture.ts';

let fixture: TabFixture | undefined;

afterEach(() => {
  fixture?.cleanup();
  fixture = undefined;
});

function run(lines: string[], loopGuard: LoopGuard | undefined): Promise<RunReport> {
  fixture = createTabFixture('none');
  return runInWorker({
    workingDirectory: fixture.workingDirectory,
    packageStoreDirectory: fixture.packageStoreDirectory,
    source: lines.join('\n'),
    ...(loopGuard ? { loopGuard } : {}),
  });
}

const SHORT_TIME_LIMIT_MS = 200;

describe('loop guard', () => {
  it('should stop an endless loop after the time limit with the line of the loop', async () => {
    const started = performance.now();
    const report = await run(['const ready = false', 'while (!ready) {}'], { timeMs: SHORT_TIME_LIMIT_MS });
    expect(report).toMatchObject({ status: 'error', kind: 'runtime', name: 'LoopGuardError', line: 2 });
    expect(performance.now() - started).toBeLessThan(5000);
  });

  it('should let a loop of a million iterations finish', async () => {
    const report = await run(['let total = 0', 'for (let i = 0; i < 1e6; i++) total += i', 'export const result = total'], { timeMs: 1000 });
    expect(report).toMatchObject({ status: 'ok', result: 499999500000 });
  });

  it('should stop a loop past the iteration limit and let a shorter one finish', async () => {
    const stopped = await run(['let n = 0', 'for (let i = 0; i < 5000; i++) { n++ }'], { iterations: 1000 });
    expect(stopped).toMatchObject({ status: 'error', name: 'LoopGuardError', line: 2 });
    const finished = await run(['let n = 0', 'for (let i = 0; i < 500; i++) { n++ }', 'export const result = n'], { iterations: 1000 });
    expect(finished).toMatchObject({ status: 'ok', result: 500 });
  });

  it('should not count time a loop spends waiting between iterations', async () => {
    const report = await run(
      ['let passes = 0', 'for (let i = 0; i < 4; i++) {', '  await new Promise((resolve) => setTimeout(resolve, 100))', '  passes++', '}', 'export const result = passes'],
      { timeMs: SHORT_TIME_LIMIT_MS },
    );
    expect(report).toMatchObject({ status: 'ok', result: 4 });
  });

  it('should keep labels, continue and single-statement bodies working', async () => {
    const report = await run(
      [
        'let total = 0',
        'outer: for (let i = 0; i < 3; i++)',
        '  for (let j = 0; j < 3; j++) {',
        '    if (j === 1) continue outer',
        '    total++',
        '  }',
        'let k = 0',
        'do k++; while (k < 5)',
        'for (const key in { a: 1, b: 2 }) total++',
        'export const result = [total, k]',
      ],
      { timeMs: 1000, iterations: 1000 },
    );
    expect(report).toMatchObject({ status: 'ok', result: [5, 5] });
  });

  it('should report the line of the loop when its body starts on the next line', async () => {
    const report = await run(['let x = 0', 'while (true)', '  x++'], { timeMs: SHORT_TIME_LIMIT_MS });
    expect(report).toMatchObject({ status: 'error', name: 'LoopGuardError', line: 2 });
  });
});
