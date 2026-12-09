/** Characters kept free for the "+N" button when not every entry fits. */
export const MORE_BUTTON_RESERVE_CHARS = 7;

/**
 * How many entries of a line fit in `availableChars` (monospace text), given
 * each entry's text length and the separator between entries. When some do not
 * fit, room is left for the "+N" button. At least one entry is always shown.
 */
export function fitEntries(lengths: readonly number[], availableChars: number, separatorLength: number): number {
  const total = lengths.reduce((sum, length, index) => sum + length + (index > 0 ? separatorLength : 0), 0);
  if (total <= availableChars) return lengths.length;
  const budget = availableChars - MORE_BUTTON_RESERVE_CHARS;
  let used = 0;
  let count = 0;
  for (const length of lengths) {
    const next = used + length + (count > 0 ? separatorLength : 0);
    if (next > budget) break;
    used = next;
    count += 1;
  }
  return Math.max(1, count);
}
