import type { Diagnostic } from '@iskorka/engine-protocol';
import type { SerializedError } from '@iskorka/engine-js/worker-messages';

import type { CompileResult, CompileTarget } from './compiler.ts';
import { COMPILER_GONE } from './compiler-service.ts';
import { compileDiagnostics } from './diagnostics.ts';
import { wrapScript } from './script-mode.ts';
import type { WrappedScript } from './script-mode.ts';
import type { ScriptItem, ScriptParser } from './script-parser.ts';
import { probedSyntaxError, syntaxProbe } from './syntax-error.ts';

// How every Gleam run starts, on either target: the tab is parsed, wrapped
// for the target and compiled by the app's compiler, and what the compiler
// said lands on the tab's lines.

export type PreparedRun =
  /** `items`: the tab's top-level items, as the parser read them. */
  | { ok: true; wrapped: WrappedScript; code: string; diagnostics: Diagnostic[]; items: ScriptItem[] }
  /** Nothing to run: the code did not parse or compile. */
  | { ok: false; error: SerializedError; diagnostics: Diagnostic[] };

export interface PrepareOptions {
  parser: ScriptParser;
  /** The app's compiler; null when a newer request of this tab replaced the request. */
  compile: (module: string, target: CompileTarget) => Promise<CompileResult | null>;
  target: CompileTarget;
  /** 1-based lines with a logpoint. */
  logpoints?: readonly number[];
}

/** `u.` with no name after the dot, where the parser stops; the compiler reads on past it and says nothing of it. */
function missingName(source: string, offset: number): string | undefined {
  const before = source[offset] === '.' ? /[a-z_]\w*$/.exec(source.slice(0, offset))?.[0] : undefined;
  return before && `A name is missing after \`${before}.\``;
}

function parseError(source: string, offset: number | null): SerializedError {
  const at = offset ?? source.length;
  const before = source.slice(0, at);
  const line = before.split('\n').length;
  const column = at - (before.lastIndexOf('\n') + 1);
  const message = offset === null ? 'The code ends before it is complete' : (missingName(source, offset) ?? 'The code cannot be read from here');
  return { kind: 'syntax', name: 'Gleam', message, line, column };
}

/** The compiler died: that says nothing about the code, so it is not the code's error. */
const COMPILER_GONE_ERROR: SerializedError = { kind: 'runtime', name: 'Gleam', message: `${COMPILER_GONE}. Run the code again to start it anew.` };

const compilerIsGone = (result: CompileResult): boolean => !result.ok && result.error === COMPILER_GONE;

/** The run's start, or null when a newer request of the tab replaced it while it compiled. */
export async function prepareRun(source: string, options: PrepareOptions): Promise<PreparedRun | null> {
  const parsed = options.parser.parse(source);
  if (!parsed.ok) {
    const probe = syntaxProbe(source, parsed.offset, options.parser);
    const probed = await options.compile(probe.module, options.target);
    if (probed === null) return null;
    if (compilerIsGone(probed)) return { ok: false, error: COMPILER_GONE_ERROR, diagnostics: [] };
    return { ok: false, error: probedSyntaxError(probed, probe, source) ?? parseError(source, parsed.offset), diagnostics: [] };
  }
  const wrapped = wrapScript(source, parsed, { target: options.target, ...(options.logpoints ? { logpoints: options.logpoints } : {}) });
  const compiled = await options.compile(wrapped.module, options.target);
  if (compiled === null) return null;
  if (compilerIsGone(compiled)) return { ok: false, error: COMPILER_GONE_ERROR, diagnostics: [] };
  const checked = compileDiagnostics(compiled, wrapped, source);
  const diagnostics = [...wrapped.diagnostics, ...checked.diagnostics];
  if (!compiled.ok) return { ok: false, error: checked.error ?? { kind: 'syntax', name: 'Gleam', message: compiled.error }, diagnostics };
  return { ok: true, wrapped, code: compiled.code, diagnostics, items: parsed.items };
}

/** The tab line of each module line (index: module line − 1); null on the wrapper's own lines. */
export const moduleSourceLines = (wrapped: WrappedScript): Array<number | null> =>
  Array.from({ length: wrapped.module.split('\n').length }, (_, index) => wrapped.lineMap.sourceLine(index + 1));
