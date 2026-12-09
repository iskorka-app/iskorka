import { describe, expect, it } from 'vitest';

import { createSerialQueue } from '../src/packages/serial-queue.ts';

describe('createSerialQueue', () => {
  it('should run jobs one at a time in the order they came', async () => {
    const enqueue = createSerialQueue();
    const events: string[] = [];
    const job = (name: string, ms: number) => async () => {
      events.push(`start ${name}`);
      await new Promise((resolve) => setTimeout(resolve, ms));
      events.push(`end ${name}`);
      return name;
    };
    const results = await Promise.all([enqueue(job('slow', 20)), enqueue(job('fast', 1))]);
    expect(results).toEqual(['slow', 'fast']);
    expect(events).toEqual(['start slow', 'end slow', 'start fast', 'end fast']);
  });

  it('should go on with the next job after one fails', async () => {
    const enqueue = createSerialQueue();
    const failed = enqueue(() => Promise.reject(new Error('broken')));
    const next = enqueue(() => Promise.resolve('next'));
    await expect(failed).rejects.toThrow('broken');
    await expect(next).resolves.toBe('next');
  });
});
