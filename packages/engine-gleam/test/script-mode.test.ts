import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { loadGleamCompiler } from '../src/compiler.ts';
import type { CompileResult, GleamCompiler } from '../src/compiler.ts';
import { PROBE_FUNCTION, magicCommentLines, wrapScript } from '../src/script-mode.ts';
import type { WrapOptions, WrappedScript } from '../src/script-mode.ts';
import { loadScriptParser } from '../src/script-parser.ts';
import type { ScriptParser } from '../src/script-parser.ts';
import { vendorPaths } from '../src/vendor.ts';

let parser: ScriptParser;
let compiler: GleamCompiler;

beforeAll(async () => {
  parser = await loadScriptParser();
  compiler = await loadGleamCompiler(vendorPaths);
});

afterAll(() => compiler.dispose());

function wrap(source: string, options?: WrapOptions): WrappedScript {
  const parsed = parser.parse(source);
  if (!parsed.ok) throw new Error(`no parse, stopped at ${parsed.offset}`);
  return wrapScript(source, parsed, options);
}

/** Every wrapping must still be Gleam the compiler takes: the only real check of the probe's form. */
function compiled(wrapped: WrappedScript): CompileResult & { ok: true } {
  const result = compiler.compile(wrapped.module);
  if (!result.ok) throw new Error(`${result.error}\n--- module ---\n${wrapped.module}`);
  return result;
}

const probes = (wrapped: WrappedScript) => wrapped.probes.map(({ line, kind }) => [line, kind]);

describe('Gleam script mode', () => {
  it('should move statements into a generated main and keep definitions at module level, in order', () => {
    const wrapped = wrap(
      [
        'import gleam/io',
        'import gleam/list',
        'pub type User {',
        '  User(name: String)',
        '}',
        'let xs = list.map([1, 2, 3], fn(x) { x * 2 })',
        'fn double(x) { x * 2 }',
        'list.length(xs)',
        'io.println("hi")',
        'double(21)',
      ].join('\n'),
    );
    expect(wrapped.mode).toBe('script');
    expect(compiled(wrapped).warnings).toEqual([]);
    // A let and a print run under a marker; expressions show their value.
    expect(probes(wrapped)).toEqual([
      [6, 'marker'],
      [8, 'auto-log'],
      [9, 'marker'],
      [10, 'auto-log'],
    ]);
  });

  // Gleam groups with blocks, not parentheses. In the source `{ 1 + 2 } * 3`
  // follows a function; moved into main it follows `-1`, and every statement
  // there sits inside a probe's own parentheses, so nothing fuses.
  it('should keep apart statements that start with a block or go on with a pipe, and wrap echo and let assert … as', () => {
    const wrapped = wrap(
      [
        'import gleam/list',
        'let x = 1',
        'x',
        '-1',
        'fn one() { 1 }',
        '{ 1 + 2 } * 3',
        '[1]',
        '|> list.map(fn(a) { a + one() })',
        'echo 1 as "one"',
        'let assert [first, ..] = [1] as "a list"',
        'first',
      ].join('\n'),
    );
    compiled(wrapped);
    expect(probes(wrapped)).toEqual([
      [2, 'marker'],
      [3, 'auto-log'],
      [4, 'auto-log'],
      [6, 'auto-log'],
      [8, 'auto-log'],
      [9, 'marker'],
      [10, 'marker'],
      [11, 'auto-log'],
    ]);
  });

  it('should wrap panic and todo, which the compiler takes as any value', () => {
    compiled(wrap('let x = 1\npanic as "stop"'));
    compiled(wrap('let x: Int = todo as "later"\nx'));
  });

  it('should leave use and assert as written', () => {
    const wrapped = wrap(['import gleam/result', 'let x = 1', 'assert x == 1', 'use y <- result.try(Ok(2))', 'Ok(x + y)'].join('\n'));
    compiled(wrapped);
    expect(wrapped.module).toContain('\nassert x == 1');
    expect(wrapped.module).toContain('\nuse y <- result.try(Ok(2))');
    expect(probes(wrapped)).toEqual([
      [2, 'marker'],
      [5, 'auto-log'],
    ]);
  });

  it('should run a tab with its own pub fn main as written, probing only what //? and logpoints point at', () => {
    const source = ['import gleam/int', 'pub fn main() {', '  let n = int.add(1, 2) //?', '  n * 2', '}'].join('\n');
    const wrapped = wrap(source, { logpoints: [4] });
    expect(wrapped.mode).toBe('module');
    compiled(wrapped);
    expect(probes(wrapped)).toEqual([
      [3, 'magic-comment'],
      [4, 'logpoint'],
    ]);
    expect(wrapped.module.replace(new RegExp(`${PROBE_FUNCTION}\\(\\d+\\)\\(`, 'g'), '').slice(0, source.length + 2)).toContain('int.add(1, 2)) //?');
  });

  it('should show a //? value on the innermost statement ending on its line', () => {
    const wrapped = wrap(['fn total(xs) {', '  let sum = xs |> list.fold(0, fn(a, b) { a + b }) //?', '  sum', '}', 'import gleam/list', 'total([1, 2])'].join('\n'));
    compiled(wrapped);
    expect(probes(wrapped)).toEqual([
      [2, 'magic-comment'],
      [6, 'auto-log'],
    ]);
  });

  // As in a JS tab: //? shows the expression that ends right before it, not one nested in it.
  it('should show with //? the value of the expression that ends right before it', () => {
    const wrapped = wrap('import gleam/list\nlet doubled = list.map([1, 2, 3], fn(x) { x * 2 }) //?\ndoubled', { logpoints: [3] });
    compiled(wrapped);
    expect(probes(wrapped)).toEqual([
      [2, 'magic-comment'],
      [3, 'logpoint'],
    ]);
    // The probe wraps the whole `list.map(…)`, not `x * 2` inside it.
    expect(wrapped.module).toContain(`let doubled = ${PROBE_FUNCTION}(1)(list.map(`);
  });

  it('should say when a //? or a logpoint points at no value', () => {
    const wrapped = wrap('let x = 1\nassert x == 1 //?\n\nx', { logpoints: [3] });
    compiled(wrapped);
    expect(wrapped.diagnostics).toEqual([
      { line: 2, message: 'magic comment does not follow an expression' },
      { line: 3, message: 'logpoint line has no expression to show' },
    ]);
  });

  it("should take a compiler error back to the tab's line and column, counting columns as the editor", () => {
    const source = ['let a = 1', 'fn f() { 1 }', 'let c = "🎉" <> 1', 'f()'].join('\n');
    const wrapped = wrap(source);
    const result = compiler.compile(wrapped.module);
    expect(result.ok).toBe(false);
    const [, line, column] = /\/src\/main\.gleam:(\d+):(\d+)/.exec(result.ok ? '' : result.error) ?? [];
    const position = wrapped.lineMap.toSource(Number(line), Number(column));
    expect(position).toEqual({ line: 3, column: source.split('\n')[2]!.indexOf('1') + 1 });
  });

  it("should give the patterns of the script's own lets, and none in module mode", () => {
    const source = 'let unused = 1\nlet #(a, b) = #(1, 2)\nfn f() {\n  let inner = 1\n  Nil\n}\na + b';
    const wrapped = wrap(source);
    expect(wrapped.scriptBindings.map(({ start, end }) => source.slice(start, end))).toEqual(['unused', '#(a, b)']);
    expect(wrap('pub fn main() {\n  let x = 1\n  Nil\n}').scriptBindings).toEqual([]);
  });

  it('should compile a tab with no statements, and declare no probe when it has none', () => {
    expect(compiled(wrap('')).warnings).toEqual([]);
    const definitions = wrap('pub fn double(x) { x * 2 }');
    compiled(definitions);
    expect(definitions.module).not.toContain(PROBE_FUNCTION);
  });

  it('should find //? comments outside strings and doc comments', () => {
    expect(magicCommentLines('let s = "a //? b" //?\n/// doc //?\nx //?\n"\\" //?"')).toEqual([1, 3]);
  });
});
