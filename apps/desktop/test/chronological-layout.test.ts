import { describe, expect, it } from 'vitest';

import { estimateRowCount, rowAt, rowOffsets } from '../src/renderer/src/output/chronological-layout.ts';

describe('estimateRowCount', () => {
  it('should give a short text one row', () => {
    expect(estimateRowCount('abc', 10)).toBe(1);
  });

  it('should give an empty text one row', () => {
    expect(estimateRowCount('', 10)).toBe(1);
  });

  it('should wrap a long text at the column width', () => {
    expect(estimateRowCount('x'.repeat(25), 10)).toBe(3);
  });

  it('should wrap every line of a text on its own', () => {
    expect(estimateRowCount(`${'x'.repeat(15)}\n\nabc`, 10)).toBe(4);
  });
});

describe('rowOffsets', () => {
  it('should put each row under the ones before it, ending with the total height', () => {
    expect(rowOffsets([20, 60, 20])).toEqual([0, 20, 80, 100]);
  });
});

describe('rowAt', () => {
  const offsets = rowOffsets([20, 60, 20]);

  it('should find the row a point falls in', () => {
    expect(rowAt(offsets, 0)).toBe(0);
    expect(rowAt(offsets, 19)).toBe(0);
    expect(rowAt(offsets, 20)).toBe(1);
    expect(rowAt(offsets, 79)).toBe(1);
    expect(rowAt(offsets, 80)).toBe(2);
  });

  it('should keep within the rows past either end', () => {
    expect(rowAt(offsets, -5)).toBe(0);
    expect(rowAt(offsets, 500)).toBe(2);
    expect(rowAt([0], 10)).toBe(0);
  });
});
