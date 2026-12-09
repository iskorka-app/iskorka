import type { SerializedError } from '@iskorka/engine-js/worker-messages';

import type { CompileResult } from './compiler.ts';
import { parseCompilerReport, reportText } from './diagnostics.ts';
import type { ScriptParser } from './script-parser.ts';

// Code the script parser cannot read (found in the manual check of Gleam,
// 2026-11-26). The parser says only where it stopped; the compiler says what
// is wrong: "There must be a 'let' to bind variable to value". The item the
// parser stopped in goes to the compiler on its own and on its own lines: a
// definition as a module, a script line inside a function, where the wrapper
// would put it. The items before it parsed, so they are left out.

export interface SyntaxProbe {
  /** What the compiler is given. */
  module: string;
  /** Lines the module has before the tab's first line. */
  lineOffset: number;
  /** The tab lines the compiler's error may be on: from the item's start to where the parser stopped. */
  firstLine: number;
  lastLine: number;
}

/** A line that may start a top-level item: not indented, and not going on with the line before. */
const ITEM_START = /^[^\s})\]|.,]/;
/** What starts a definition rather than a script line. */
const DEFINITION = /^(?:pub\b|import\b|type\b|const\b|@|fn\s+[a-z_])/;
/** Blank lines and comments before an item. */
const LEADING_SPACE = /^(?:\s|\/\/.*)*/;
/** Each candidate start costs a parse of the code before it. */
const MAX_PREFIX_PARSES = 20;

/** The item the parser stopped in, `stoppedAt` (null: at the end), ready for the compiler. */
export function syntaxProbe(source: string, stoppedAt: number | null, parser: ScriptParser): SyntaxProbe {
  const lines = source.split('\n');
  const stopLine = source.slice(0, Math.min(stoppedAt ?? source.length, source.length)).split('\n').length - 1;
  let start = 0;
  let parses = 0;
  for (let line = stopLine; line > 0 && parses < MAX_PREFIX_PARSES; line -= 1) {
    if (!ITEM_START.test(lines[line] ?? '')) continue;
    parses += 1;
    if (parser.parse(lines.slice(0, line).join('\n')).ok) {
      start = line;
      break;
    }
  }
  const rest = lines.slice(start).join('\n');
  const before = '\n'.repeat(start);
  const lineRange = { firstLine: start + 1, lastLine: stopLine + 1 };
  if (DEFINITION.test(rest.replace(LEADING_SPACE, ''))) return { module: before + rest, lineOffset: 0, ...lineRange };
  return { module: `fn main() {\n${before}${rest}\n}\n`, lineOffset: 1, ...lineRange };
}

/** The compiler's syntax error on the tab's line; undefined when it saw none where the parser stopped. */
export function probedSyntaxError(result: CompileResult, probe: SyntaxProbe, source: string): SerializedError | undefined {
  if (result.ok) return undefined;
  const [item] = parseCompilerReport(result.error);
  if (item?.severity !== 'error' || item.title !== 'Syntax error' || item.line === undefined) return undefined;
  const line = item.line - probe.lineOffset;
  if (line < probe.firstLine || line > probe.lastLine) return undefined;
  // The compiler counts code points from 1; the tab, UTF-16 units from 0.
  const before = item.column === undefined ? undefined : Array.from(source.split('\n')[line - 1] ?? '').slice(0, item.column - 1);
  return { kind: 'syntax', name: 'Gleam', message: reportText(item), line, ...(before ? { column: before.join('').length } : {}) };
}
