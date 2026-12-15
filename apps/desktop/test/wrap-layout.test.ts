import { describe, expect, it } from 'vitest';

import { layoutWrappedOutput } from '../src/renderer/src/output/wrap-layout.ts';
import type { WrapLayoutInput } from '../src/renderer/src/output/wrap-layout.ts';

const LINE = 20;

/** Code of `lineCount` lines, each one row high unless `rows` says otherwise. */
function code(lineCount: number, rows: Record<number, number> = {}): Pick<WrapLayoutInput, 'topOf' | 'contentBottom' | 'lineCount'> {
  const tops: number[] = [];
  let top = 0;
  for (let line = 1; line <= lineCount; line += 1) {
    tops[line] = top;
    top += (rows[line] ?? 1) * LINE;
  }
  return { topOf: (line) => tops[line] ?? 0, contentBottom: top, lineCount };
}

function layout(input: Partial<WrapLayoutInput> & Pick<WrapLayoutInput, 'rows'>) {
  return layoutWrappedOutput({ ...code(10), lineHeight: LINE, standing: new Map(), holdGaps: false, ...input });
}

describe('layoutWrappedOutput', () => {
  it('should need no gap when a value fits its own line', () => {
    const result = layout({ rows: [{ line: 2, height: LINE }, { line: 3, height: LINE }] });
    expect(result.gaps).toEqual(new Map());
    expect(result.room.get(2)).toBe(LINE);
  });

  it('should let a value take the rows of lines below that have no output', () => {
    const result = layout({ rows: [{ line: 2, height: 3 * LINE }, { line: 6, height: LINE }] });
    expect(result.gaps).toEqual(new Map());
    expect(result.room.get(2)).toBe(4 * LINE);
  });

  it('should open a gap above the next line with output when the free rows are not enough', () => {
    const result = layout({ rows: [{ line: 2, height: 5 * LINE }, { line: 4, height: LINE }] });
    expect(result.gaps).toEqual(new Map([[3, 3 * LINE]]));
  });

  it('should open the gap under the last line when the value runs past the end of the code', () => {
    const result = layout({ rows: [{ line: 9, height: 4 * LINE }] });
    expect(result.gaps).toEqual(new Map([[10, 2 * LINE]]));
  });

  it('should count a wrapped line of code as the room it takes', () => {
    const result = layoutWrappedOutput({ ...code(5, { 2: 3 }), lineHeight: LINE, standing: new Map(), holdGaps: false, rows: [{ line: 2, height: 3 * LINE }, { line: 3, height: LINE }] });
    expect(result.gaps).toEqual(new Map());
    expect(result.room.get(2)).toBe(3 * LINE);
  });

  it('should give every value its own gap when values stand one under another', () => {
    // The last one has the free lines down to the end of the code.
    const rows = [1, 2, 3].map((line) => ({ line, height: 2 * LINE }));
    expect(layout({ rows }).gaps).toEqual(new Map([[1, LINE], [2, LINE]]));
  });

  it('should keep a standing gap while a run goes and let it shrink once the run is over', () => {
    const rows = [{ line: 2, height: 2 * LINE }, { line: 3, height: LINE }];
    const standing = new Map([[2, 4 * LINE]]);
    expect(layout({ rows, standing, holdGaps: true }).gaps).toEqual(new Map([[2, 4 * LINE]]));
    expect(layout({ rows, standing, holdGaps: false }).gaps).toEqual(new Map([[2, LINE]]));
  });

  it('should grow a gap at once while a run goes', () => {
    const rows = [{ line: 2, height: 6 * LINE }, { line: 3, height: LINE }];
    const standing = new Map([[2, LINE]]);
    expect(layout({ rows, standing, holdGaps: true }).gaps).toEqual(new Map([[2, 5 * LINE]]));
  });

  it('should drop a standing gap whose line no longer has room to make once the run is over', () => {
    const standing = new Map([[5, 3 * LINE]]);
    expect(layout({ rows: [{ line: 2, height: LINE }], standing, holdGaps: false }).gaps).toEqual(new Map());
    expect(layout({ rows: [{ line: 2, height: LINE }], standing, holdGaps: true }).gaps).toEqual(new Map([[5, 3 * LINE]]));
  });
});
