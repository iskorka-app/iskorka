import { describe, expect, it } from 'vitest';

import { MORE_BUTTON_RESERVE_CHARS, fitEntries } from '../src/renderer/src/output/fit-entries.ts';

describe('fitEntries', () => {
  it('should show every entry when they all fit', () => {
    expect(fitEntries([1, 1, 1], 7, 2)).toBe(3);
  });

  it('should leave room for the +N button when some entries do not fit', () => {
    const lengths = Array.from({ length: 10 }, () => 1);
    expect(fitEntries(lengths, 10 + MORE_BUTTON_RESERVE_CHARS, 1)).toBe(5);
  });

  it('should always show at least one entry, even a long one', () => {
    expect(fitEntries([500, 1], 40, 2)).toBe(1);
  });

  it('should show nothing for a line without entries', () => {
    expect(fitEntries([], 40, 2)).toBe(0);
  });
});
