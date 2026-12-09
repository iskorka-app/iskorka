import type { CompileTarget } from './compiler.ts';
import { ModuleBuilder } from './line-map.ts';
import type { LineMap } from './line-map.ts';
import type { ScriptItem, Span } from './script-parser.ts';

// Script mode: the tab's statements go into a
// generated `pub fn main`, its imports, types, constants and functions stay
// module-level in their order. A tab with its own `pub fn main` runs as the
// module it is. Values come from probes: `iskorka_at(ID)(e)` encloses the
// value it shows in parentheses of its own, so no statement of the tab can
// fuse with it, and it is one site for both moments a run needs — the callee
// runs before `e` (the statement started: output and errors belong to it) and
// the function it returns gets `e`'s value.
//
// What a line shows follows the JS tabs: a top-level expression
// shows its value; a `let` only with `//?` or a logpoint, as `const` in JS;
// a top-level print (`io.println`, `echo`) shows its output, not its Nil, as
// Elixir's IO.puts. `use` and `assert` are never wrapped: a probe would break
// `use`'s callback and turn an assert's comparison into a call, losing what
// its error shows. Statements after them take the attribution back.
//
// The probe is an external of the target the module is compiled for: a
// module the JS run serves, or the BEAM runner's Erlang module.

/** The probe module the run provides next to the compiled module. */
export const PROBE_MODULE = './iskorka_probe.mjs';
/** The BEAM runner's probe module (engines/beam, BeamRunner.Gleam). */
export const PROBE_ERLANG_MODULE = 'iskorka_probe';
export const PROBE_FUNCTION = 'iskorka_at';

export type ProbeKind = 'auto-log' | 'magic-comment' | 'logpoint' | 'marker';

export interface ScriptProbe {
  id: number;
  /** The tab line whose value it shows, or that a marker attributes output to. */
  line: number;
  /** `marker`: shows nothing, only says which top-level statement runs. */
  kind: ProbeKind;
  /** A probe on a top-level statement: output while it runs is that statement's. */
  topLevel: boolean;
}

export interface WrappedScript {
  mode: 'script' | 'module';
  /** The target the module is for: its probe is that target's external. */
  target: CompileTarget;
  /** The module the compiler gets. */
  module: string;
  lineMap: LineMap;
  probes: ScriptProbe[];
  /**
   * The patterns of the script's own `let`s, as source spans: an unused
   * variable bound there was only meant to be looked at, so
   * that warning is hidden there and nowhere else.
   */
  scriptBindings: Span[];
  /** The lines top-level expressions start on, in script mode: the tab shows their values, so they are used. */
  scriptExpressionLines: number[];
  /** Magic comments and logpoints that point at no value. */
  diagnostics: Array<{ line: number; message: string }>;
}

export interface WrapOptions {
  /** 1-based lines with a logpoint. */
  logpoints?: readonly number[];
  /** JavaScript when absent. */
  target?: CompileTarget;
}

const STATEMENT_KINDS: ReadonlySet<string> = new Set(['let', 'let-assert', 'use', 'assert', 'expression']);
const isStatement = (item: ScriptItem): boolean => STATEMENT_KINDS.has(item.kind);

const PROBE_EXTERNALS: Readonly<Record<CompileTarget, string>> = {
  javascript: `@external(javascript, "${PROBE_MODULE}", "at")`,
  erlang: `@external(erlang, "${PROBE_ERLANG_MODULE}", "at")`,
};
const probeDeclaration = (target: CompileTarget): string => `\n\n${PROBE_EXTERNALS[target]}\nfn ${PROBE_FUNCTION}(id: Int) -> fn(a) -> a\n`;
const MAIN_OPENING = '\npub fn main() {';
const MAIN_CLOSING = '\n}\n';
/** The body of a generated main with no statements: Gleam has no empty function bodies. */
const EMPTY_MAIN_BODY = '\n  Nil';

interface Comment {
  line: number;
  /** Where its `//` starts. */
  start: number;
  /** A `//?`: show the value before it. */
  magic: boolean;
}

/**
 * The source's comments, found by scanning it as Gleam lexes it: a `//`
 * inside a string literal is no comment, and `///` is a doc comment, not `//?`.
 */
function commentsOf(source: string): Comment[] {
  const comments: Comment[] = [];
  let line = 1;
  for (let index = 0; index < source.length; index += 1) {
    const char = source[index];
    if (char === '\n') line += 1;
    else if (char === '"') {
      for (index += 1; index < source.length && source[index] !== '"'; index += 1) {
        if (source[index] === '\\') index += 1;
        else if (source[index] === '\n') line += 1;
      }
    } else if (char === '/' && source[index + 1] === '/') {
      comments.push({ line, start: index, magic: source[index + 2] === '?' });
      while (index + 1 < source.length && source[index + 1] !== '\n') index += 1;
    }
  }
  return comments;
}

/** Lines with a `//?` comment. */
export const magicCommentLines = (source: string): number[] => commentsOf(source).flatMap((comment) => (comment.magic ? [comment.line] : []));

interface Wrap {
  value: Span;
  id: number;
}

export function wrapScript(source: string, parsed: { items: readonly ScriptItem[]; nested: readonly ScriptItem[] }, options: WrapOptions = {}): WrappedScript {
  const { items, nested } = parsed;
  const lineOf = (offset: number): number => {
    let line = 1;
    for (let index = source.indexOf('\n'); index !== -1 && index < offset; index = source.indexOf('\n', index + 1)) line += 1;
    return line;
  };
  /** The line a statement ends on: that of its last character. */
  const endLine = (span: Span): number => lineOf(Math.max(span.start, span.end - 1));

  const mode = items.some((item) => item.kind === 'function' && item.name === 'main' && item.isPublic === true) ? 'module' : 'script';
  const topStatements = items.filter(isStatement);
  const allStatements = [...topStatements, ...nested];
  const diagnostics: WrappedScript['diagnostics'] = [];

  // A user probe goes on the statement that ends right where the line's code
  // does — before its comment — as in a JS tab: `list.map(xs, fn(x) { x * 2 }) //?`
  // shows the list, not each `x * 2`. Of statements ending there, the outermost.
  const comments = commentsOf(source);
  const lineStarts = [0, ...[...source.matchAll(/\n/g)].map((match) => (match.index ?? 0) + 1)];
  const codeEnd = (line: number): number => {
    const start = lineStarts[line - 1] ?? source.length;
    const lineEnd = (lineStarts[line] ?? source.length + 1) - 1;
    let end = comments.find((comment) => comment.line === line)?.start ?? lineEnd;
    while (end > start && /\s/.test(source[end - 1] ?? '')) end -= 1;
    return end;
  };
  const chosen = new Map<ScriptItem, ProbeKind>();
  const target = (line: number, kind: 'magic-comment' | 'logpoint', missing: string): void => {
    const end = codeEnd(line);
    const statement = allStatements.filter((candidate) => candidate.end === end).sort((a, b) => b.end - b.start - (a.end - a.start))[0];
    if (!statement?.value) diagnostics.push({ line, message: missing });
    else if (chosen.get(statement) !== 'logpoint') chosen.set(statement, kind);
  };
  for (const comment of comments) if (comment.magic) target(comment.line, 'magic-comment', 'magic comment does not follow an expression');
  for (const line of options.logpoints ?? []) target(line, 'logpoint', 'logpoint line has no expression to show');

  // In script mode every top-level statement that can be wrapped carries a probe, shown or not.
  if (mode === 'script') {
    for (const statement of topStatements) {
      if (!statement.value || chosen.has(statement)) continue;
      chosen.set(statement, statement.kind === 'expression' && !statement.prints ? 'auto-log' : 'marker');
    }
  }

  const ordered = [...chosen].sort(([a], [b]) => a.start - b.start);
  const probes: ScriptProbe[] = [];
  const wraps: Wrap[] = [];
  const topLevel = new Set(topStatements);
  for (const [statement, kind] of ordered) {
    const id = probes.length + 1;
    probes.push({ id, line: endLine(statement), kind, topLevel: mode === 'script' && topLevel.has(statement) });
    if (statement.value) wraps.push({ value: statement.value, id });
  }

  const builder = new ModuleBuilder(source);
  /** Copies source[start, end) with the probes that open or close inside it. */
  const copy = (start: number, end: number): void => {
    // An opening belongs to the piece it starts in, a closing to the piece it ends;
    // at one offset closings go before openings, the inner one closing first and the outer one opening first.
    const inserts = wraps
      .flatMap(({ value, id }) => [
        { offset: value.start, text: `${PROBE_FUNCTION}(${id})(`, order: 1, size: -(value.end - value.start) },
        { offset: value.end, text: ')', order: 0, size: value.end - value.start },
      ])
      .filter(({ offset, order }) => (order === 1 ? offset >= start && offset < end : offset > start && offset <= end))
      .sort((a, b) => a.offset - b.offset || a.order - b.order || a.size - b.size);
    let cursor = start;
    for (const insert of inserts) {
      builder.copy(cursor, insert.offset);
      builder.add(insert.text);
      cursor = insert.offset;
    }
    builder.copy(cursor, end);
  };

  if (mode === 'module') {
    copy(0, source.length);
  } else {
    // Each item takes the text before it (comments, a function's attributes) along.
    const segments = items.map((item, index) => ({ item, start: index === 0 ? 0 : (items[index - 1]?.end ?? 0), end: item.end }));
    for (const { item, start, end } of segments) if (!isStatement(item)) copy(start, end);
    builder.add(MAIN_OPENING);
    for (const { item, start, end } of segments) if (isStatement(item)) copy(start, end);
    if (topStatements.length === 0) builder.add(EMPTY_MAIN_BODY);
    builder.add(MAIN_CLOSING);
  }
  const compileTarget = options.target ?? 'javascript';
  if (wraps.length > 0) builder.add(probeDeclaration(compileTarget));

  const { module, lineMap } = builder.build();
  return {
    mode,
    target: compileTarget,
    module,
    lineMap,
    probes,
    scriptBindings: mode === 'script' ? topStatements.flatMap((statement) => (statement.pattern ? [statement.pattern] : [])) : [],
    scriptExpressionLines: mode === 'script' ? topStatements.filter((statement) => statement.kind === 'expression').map((statement) => lineOf(statement.start)) : [],
    diagnostics,
  };
}
