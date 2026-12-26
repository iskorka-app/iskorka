// A source's comments and strings, found by reading it as Gleam lexes it: a
// `//` inside a string literal is no comment.

export interface Comment {
  /** Its line, from 1. */
  line: number;
  /** Where its `//` starts, and where its line ends. */
  start: number;
  end: number;
  /** A `//?`: show the value before it. */
  magic: boolean;
}

export interface SourceScan {
  comments: Comment[];
  /** The lines, from 1, that start inside a string: their indentation is the string's. */
  stringLines: Set<number>;
}

export function scanSource(source: string): SourceScan {
  const comments: Comment[] = [];
  const stringLines = new Set<number>();
  let line = 1;
  for (let index = 0; index < source.length; index += 1) {
    const char = source[index];
    if (char === '\n') line += 1;
    else if (char === '"') {
      for (index += 1; index < source.length && source[index] !== '"'; index += 1) {
        // An escaped character may be a line break: it is counted as any other.
        if (source[index] === '\\' && source[index + 1] !== '\n') index += 1;
        else if (source[index] === '\n') {
          line += 1;
          stringLines.add(line);
        }
      }
    } else if (char === '/' && source[index + 1] === '/') {
      const start = index;
      while (index + 1 < source.length && source[index + 1] !== '\n') index += 1;
      // `///` is a doc comment, not `//?`.
      comments.push({ line, start, end: index + 1, magic: source[start + 2] === '?' });
    }
  }
  return { comments, stringLines };
}
