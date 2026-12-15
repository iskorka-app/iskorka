// Where wrapped values of the by-line output go. A value stands opposite its
// line of code and takes the room down to the next line with output: its own
// line, wrapped or not, and the lines under it that have no output. When that
// is not enough, a gap opens in the code right above that next line (after the
// last line, for the last value), as tall as what is missing. Nothing is cut.

/** A line with output and the height its value takes once wrapped, in pixels. */
export interface WrapLayoutRow {
  line: number;
  height: number;
}

export interface WrapLayoutInput {
  /** Lines with output, in line order. */
  rows: readonly WrapLayoutRow[];
  /** The top of a line of code, as if no gaps were open. */
  topOf: (line: number) => number;
  /** The bottom of the code, as if no gaps were open. */
  contentBottom: number;
  lineCount: number;
  lineHeight: number;
  /** The gaps open now: the line they follow → their height. */
  standing: ReadonlyMap<number, number>;
  /**
   * A run is going: gaps may grow but not shrink. While the code is typed, it
   * reruns at every pause, and a value that is shorter for a moment would make
   * the code below jump up and back down.
   */
  holdGaps: boolean;
}

export interface WrapLayout {
  /** Gaps to open: the line they follow → their height. */
  gaps: Map<number, number>;
  /** The room of each line with output before any gap, for fitting its entries. */
  room: Map<number, number>;
}

export function layoutWrappedOutput({ rows, topOf, contentBottom, lineCount, lineHeight, standing, holdGaps }: WrapLayoutInput): WrapLayout {
  const gaps = new Map<number, number>();
  const room = new Map<number, number>();
  rows.forEach((row, index) => {
    const next = rows[index + 1];
    const available = Math.max(lineHeight, (next ? topOf(next.line) : contentBottom) - topOf(row.line));
    room.set(row.line, available);
    const missing = row.height - available;
    if (missing > 0) gaps.set(next ? next.line - 1 : lineCount, missing);
  });
  if (holdGaps) {
    for (const [line, height] of standing) gaps.set(line, Math.max(height, gaps.get(line) ?? 0));
  }
  return { gaps, room };
}
