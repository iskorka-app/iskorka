import type { Diagnostic } from '@iskorka/engine-protocol';
import type { SerializedError } from '@iskorka/engine-js/worker-messages';

import type { CompileResult, CompileTarget } from './compiler.ts';
import type { WrappedScript } from './script-mode.ts';

// The compiler's errors and warnings on the tab's lines.
// Its report quotes the wrapped module, probes and all, so the code it quotes
// is left out: the tab shows the title, what the carets say, the
// explanation and the hint, at the place the line map gives.

export interface ReportItem {
  severity: 'error' | 'warning';
  title: string;
  /** Where in the module: line, and column in code points (1-based). */
  line?: number;
  column?: number;
  /** What the carets under the code say. */
  label?: string;
  /** The explanation after the quoted code. */
  body?: string;
  hint?: string;
}

const ITEM_START = /^(error|warning): /m;
/** A place in the module compiled, or in the code `gleam format` reads. */
const LOCATION = /┌─ (?:\/src\/main\.gleam|<stdin>):(\d+):(\d+)/;
const CARETS = /^\s*│\s*\^+\s*(.*)$/;
/** A line of the quoted code: `  │`, `12 │ …`, `  ┌─ …`. */
const QUOTE = /^\s*(\d+\s*)?[│┌]/;

/** Splits the compiler's text (an error, or a warning from pop_warning) into its items. */
export function parseCompilerReport(report: string): ReportItem[] {
  const starts = [...report.matchAll(new RegExp(ITEM_START.source, 'gm'))].map((match) => match.index ?? 0);
  return starts.map((start, index) => parseItem(report.slice(start, starts[index + 1] ?? report.length)));
}

function parseItem(text: string): ReportItem {
  const lines = text.split('\n');
  const [, severity = 'error', title = ''] = /^(error|warning): (.*)$/.exec(lines[0] ?? '') ?? [];
  const location = LOCATION.exec(text);
  const label = lines.map((line) => CARETS.exec(line)?.[1]?.trim()).find((found) => found !== undefined && found !== '');
  const lastQuote = lines.reduce((last, line, index) => (QUOTE.test(line) ? index : last), 0);
  const after = lines.slice(lastQuote + 1).join('\n');
  const [explanation = '', hint] = after.split(/^Hint: /m);
  // "Expected type:\n\n    Int" reads "Expected type: Int" in a hover.
  const body = explanation
    .replace(/:\n\n\s+/g, ': ')
    .replace(/\n{2,}/g, '\n')
    .trim();
  return {
    severity: severity === 'warning' ? 'warning' : 'error',
    title,
    ...(location ? { line: Number(location[1]), column: Number(location[2]) } : {}),
    ...(label ? { label } : {}),
    ...(body ? { body } : {}),
    ...(hint?.trim() ? { hint: hint.trim().replace(/\s*\n\s*/g, ' ') } : {}),
  };
}

/** An item as the tab shows it: title, what the carets say, the explanation, the hint. */
export const reportText = (item: ReportItem): string =>
  [item.label ? `${item.title}: ${item.label}` : item.title, item.body, item.hint ? `Hint: ${item.hint}` : undefined].filter(Boolean).join('\n');

/** The tab's line and 0-based column of an item; the line alone when the place is the wrapper's text. */
function placeOf(item: ReportItem, wrapped: WrappedScript): { line: number; column?: number } | undefined {
  if (item.line === undefined) return undefined;
  const position = item.column === undefined ? null : wrapped.lineMap.toSource(item.line, item.column);
  if (position) return { line: position.line, column: position.column - 1 };
  const line = wrapped.lineMap.sourceLine(item.line);
  return line === null ? undefined : { line };
}

const UNUSED_VALUE = new Set(['Unused value', 'Unused result value']);
/**
 * The compiler's one package has no dependencies, so it calls every import
 * of an installed package transitive and says to `gleam add` it: the tab has
 * nothing to fix.
 */
const TRANSITIVE_IMPORT = 'Transitive dependency imported';

/**
 * Whether a warning only says what script mode makes so: a variable a script
 * line binds to look at it, or the value of a top-level
 * expression, which the tab shows. Anything the wrapper wrote is the app's
 * business too.
 */
function scriptNoise(item: ReportItem, place: { line: number; column?: number } | undefined, wrapped: WrappedScript, source: string): boolean {
  if (!place) return true;
  if (item.title === 'Unused variable' && place.column !== undefined) {
    const offset = offsetOf(source, place.line, place.column);
    return wrapped.scriptBindings.some(({ start, end }) => offset >= start && offset < end);
  }
  return UNUSED_VALUE.has(item.title) && wrapped.scriptExpressionLines.includes(place.line);
}

function offsetOf(source: string, line: number, column: number): number {
  let offset = 0;
  for (let current = 1; current < line; current += 1) offset = source.indexOf('\n', offset) + 1;
  return offset + column;
}

/** Names a script's own lets bind, as they are written in its patterns. */
const boundNames = (wrapped: WrappedScript, source: string): Set<string> =>
  new Set(wrapped.scriptBindings.flatMap(({ start, end }) => source.slice(start, end).match(/\b[a-z][a-zA-Z0-9_]*\b/g) ?? []));

/** Each target's name in the compiler's words, and the environment of the other one, where such code runs. */
const TARGETS: Readonly<Record<CompileTarget, { name: string; other: string }>> = {
  javascript: { name: 'JavaScript', other: 'Gleam · BEAM' },
  erlang: { name: 'Erlang', other: 'Gleam · JavaScript' },
};
/** Packages only a BEAM tab has: gleam_erlang and gleam_otp. */
const BEAM_ONLY_MODULE = /No module has been found with the name `gleam\/(erlang|otp)(\/[a-z_/]+)?`/;
const UNKNOWN_MODULE = /No module has been found with the name `([a-z][a-z0-9_]*(?:\/[a-z][a-z0-9_]*)*)`/;

/** The Hex package a module most likely comes from: gleam/json from gleam_json, lustre/element from lustre. */
function likelyPackage(module: string): string {
  const [first = module, second] = module.split('/');
  return first === 'gleam' && second !== undefined ? `gleam_${second}` : first;
}

/** What the app adds to an item, where script mode or the target is the reason. */
function withAppHint(item: ReportItem, wrapped: WrappedScript, source: string): ReportItem {
  const { name: targetName, other } = TARGETS[wrapped.target];
  if (item.title === 'Unsupported target') {
    return { ...item, hint: `This code needs an external the ${targetName} target has no implementation of: switch the tab to ${other}.` };
  }
  if (wrapped.target === 'javascript' && item.title === 'Unknown module' && BEAM_ONLY_MODULE.test(item.body ?? '')) {
    return { ...item, hint: `gleam_erlang and gleam_otp run on the BEAM only: switch the tab to ${other}.` };
  }
  // Neither vendored nor installed: most likely in a Hex package.
  const missing = item.title === 'Unknown module' ? UNKNOWN_MODULE.exec(item.body ?? '')?.[1] : undefined;
  if (missing) return { ...item, hint: `Install its package in the Packages panel: likely ${likelyPackage(missing)}.` };
  const name = /The name `([a-z][a-zA-Z0-9_]*)` is not in scope/.exec(item.body ?? '')?.[1];
  if (item.title === 'Unknown variable' && name && boundNames(wrapped, source).has(name)) {
    return { ...item, hint: `Script lines run inside a generated main, so a function of the tab cannot see \`${name}\`: pass it as an argument.` };
  }
  return item;
}

export interface CompileDiagnostics {
  /** The first error, for the run; absent when the module compiled. */
  error?: SerializedError;
  /** Every error and warning left to show, on the tab's lines. */
  diagnostics: Diagnostic[];
}

export function compileDiagnostics(result: CompileResult, wrapped: WrappedScript, source: string): CompileDiagnostics {
  const items = [...(result.ok ? [] : parseCompilerReport(result.error)), ...result.warnings.flatMap(parseCompilerReport)];
  const diagnostics: Diagnostic[] = [];
  let error: SerializedError | undefined;
  for (const parsed of items) {
    const place = placeOf(parsed, wrapped);
    if (parsed.severity === 'warning' && (parsed.title === TRANSITIVE_IMPORT || scriptNoise(parsed, place, wrapped, source))) continue;
    const item = withAppHint(parsed, wrapped, source);
    const message = reportText(item);
    if (place) diagnostics.push({ line: place.line, message, severity: item.severity, source: 'compiler', ...(place.column === undefined ? {} : { column: place.column }) });
    if (item.severity === 'error' && !error) error = { kind: 'syntax', name: 'Gleam', message, ...(place ? { line: place.line, ...(place.column === undefined ? {} : { column: place.column }) } : {}) };
  }
  // A failed compile with no item read is still a failure, in the compiler's words.
  if (!result.ok && !error) error = { kind: 'syntax', name: 'Gleam', message: result.error.trim() };
  return { ...(error ? { error } : {}), diagnostics };
}
