// Where text of a wrapped module came from. The wrapper
// builds the module from pieces of the tab's source and text of its own; the
// map turns what the compiler and the running code report (a module line, a
// column in code points) back into the tab's line and column (UTF-16, as the
// editor counts), or says the place is the wrapper's own text.

/** 1-based line and column in the tab's source; the column counts UTF-16 code units. */
export interface SourcePosition {
  line: number;
  column: number;
}

export interface LineMap {
  /** A compiler position in the module (1-based line, 1-based column in code points), in the source; null on the wrapper's own text. */
  toSource(line: number, column: number): SourcePosition | null;
  /** The source line of a module line, for reports that carry a line only: that of the first source text on it. */
  sourceLine(line: number): number | null;
}

interface Piece {
  moduleStart: number;
  length: number;
  /** Where the piece starts in the source; null for the wrapper's text. */
  sourceStart: number | null;
}

const lineStarts = (text: string): number[] => {
  const starts = [0];
  for (let index = text.indexOf('\n'); index !== -1; index = text.indexOf('\n', index + 1)) starts.push(index + 1);
  return starts;
};

/** The 0-based line holding an offset: the last line start at or before it. */
function lineIndexOf(starts: readonly number[], offset: number): number {
  let low = 0;
  let high = starts.length - 1;
  while (low < high) {
    const middle = (low + high + 1) >> 1;
    if ((starts[middle] ?? 0) <= offset) low = middle;
    else high = middle - 1;
  }
  return low;
}

/** Builds a module from source ranges and generated text, keeping where each piece came from. */
export class ModuleBuilder {
  private text = '';
  private readonly pieces: Piece[] = [];
  private readonly source: string;

  constructor(source: string) {
    this.source = source;
  }

  /** Appends source[start, end). */
  copy(start: number, end: number): void {
    if (end <= start) return;
    this.pieces.push({ moduleStart: this.text.length, length: end - start, sourceStart: start });
    this.text += this.source.slice(start, end);
  }

  /** Appends the wrapper's own text. */
  add(text: string): void {
    if (text === '') return;
    this.pieces.push({ moduleStart: this.text.length, length: text.length, sourceStart: null });
    this.text += text;
  }

  build(): { module: string; lineMap: LineMap } {
    const module = this.text;
    const pieces = [...this.pieces];
    const moduleLines = lineStarts(module);
    const sourceLines = lineStarts(this.source);

    const pieceAt = (offset: number): Piece | undefined => pieces.find((piece) => offset >= piece.moduleStart && offset < piece.moduleStart + piece.length);
    const sourcePosition = (offset: number): SourcePosition => {
      const index = lineIndexOf(sourceLines, offset);
      return { line: index + 1, column: offset - (sourceLines[index] ?? 0) + 1 };
    };

    return {
      module,
      lineMap: {
        toSource(line, column) {
          const lineStart = moduleLines[line - 1];
          if (lineStart === undefined) return null;
          // Columns count code points: step over surrogate pairs as one.
          let offset = lineStart;
          for (let step = 1; step < column && offset < module.length && module[offset] !== '\n'; step += 1) {
            offset += (module.codePointAt(offset) ?? 0) > 0xffff ? 2 : 1;
          }
          const piece = pieceAt(offset);
          if (!piece || piece.sourceStart === null) return null;
          return sourcePosition(piece.sourceStart + (offset - piece.moduleStart));
        },
        sourceLine(line) {
          const lineStart = moduleLines[line - 1];
          if (lineStart === undefined) return null;
          const lineEnd = moduleLines[line] ?? module.length;
          const piece = pieces.find((candidate) => candidate.sourceStart !== null && candidate.moduleStart < lineEnd && candidate.moduleStart + candidate.length > lineStart);
          if (!piece || piece.sourceStart === null) return null;
          return sourcePosition(piece.sourceStart + Math.max(0, lineStart - piece.moduleStart)).line;
        },
      },
    };
  }
}
