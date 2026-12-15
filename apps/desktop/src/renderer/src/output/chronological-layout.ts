// Rows of the chronological output when values wrap: each row is as tall as
// its value, so rows are placed by the heights before them. A row that was
// never drawn has an estimate from its length; a drawn one, its measured height.

/** Rows a text takes in a monospace column of `columns` characters: each of its lines wraps on its own. */
export function estimateRowCount(text: string, columns: number): number {
  const width = Math.max(1, columns);
  return text.split('\n').reduce((rows, line) => rows + Math.max(1, Math.ceil(line.length / width)), 0);
}

/** The top of every row, and after them the height of all rows. */
export function rowOffsets(heights: readonly number[]): number[] {
  const offsets = [0];
  for (const height of heights) offsets.push((offsets.at(-1) ?? 0) + height);
  return offsets;
}

/** The row at a point, by its offsets (rowOffsets); the first or the last row past either end. */
export function rowAt(offsets: readonly number[], top: number): number {
  const last = Math.max(0, offsets.length - 2);
  let low = 0;
  let high = last;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if ((offsets[middle] ?? 0) <= top) low = middle;
    else high = middle - 1;
  }
  return low;
}
