import { describe, expect, it } from 'vitest';

import { guarded } from '../src/main/guarded.ts';

function recorder() {
  const reported: Array<{ error: unknown; source: string }> = [];
  return { reported, report: (error: unknown, source: string) => reported.push({ error, source }) };
}

describe('guarded', () => {
  it('should pass the arguments through and report nothing when the listener works', () => {
    const { reported, report } = recorder();
    const seen: unknown[] = [];
    guarded('ipc:test', (a: number, b: string) => seen.push(a, b), report)(1, 'x');
    expect(seen).toEqual([1, 'x']);
    expect(reported).toEqual([]);
  });

  it('should report what the listener throws instead of throwing it', () => {
    const { reported, report } = recorder();
    const error = new Error('thrown');
    const listener = guarded(
      'ipc:settings:save',
      () => {
        throw error;
      },
      report,
    );
    expect(() => listener()).not.toThrow();
    expect(reported).toEqual([{ error, source: 'ipc:settings:save' }]);
  });

  it('should report what an async listener rejects with', async () => {
    const { reported, report } = recorder();
    const error = new Error('rejected');
    guarded('ipc:test', async () => Promise.reject(error), report)();
    await expect.poll(() => reported).toEqual([{ error, source: 'ipc:test' }]);
  });
});
