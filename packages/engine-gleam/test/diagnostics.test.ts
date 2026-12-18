import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { loadGleamCompiler } from '../src/compiler.ts';
import type { CompileTarget, GleamCompiler } from '../src/compiler.ts';
import { compileDiagnostics, parseCompilerReport } from '../src/diagnostics.ts';
import { PROBE_FUNCTION, wrapScript } from '../src/script-mode.ts';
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

/** The tab's diagnostics and run error, through the real parser, wrapper and compiler. */
function check(source: string, target: CompileTarget = 'javascript') {
  const parsed = parser.parse(source);
  if (!parsed.ok) throw new Error(`no parse, stopped at ${parsed.offset}`);
  const wrapped = wrapScript(source, parsed, { target });
  return compileDiagnostics(compiler.compile(wrapped.module, target), wrapped, source);
}

describe('Gleam compiler diagnostics', () => {
  it("should read every item of the compiler's report: title, place, what the carets say, the explanation, the hint", () => {
    const report = compiler.compile('pub fn main() {\n  let a: Int = "x"\n  let b: String = 1\n  #(a, b)\n}\n');
    expect(report.ok).toBe(false);
    const items = parseCompilerReport(report.ok ? '' : report.error);
    expect(items).toEqual([
      { severity: 'error', title: 'Type mismatch', line: 2, column: 16, body: 'Expected type: Int\nFound type: String' },
      { severity: 'error', title: 'Type mismatch', line: 3, column: 19, body: 'Expected type: String\nFound type: Int' },
    ]);
    const warning = parseCompilerReport(compiler.compile('pub fn main() {\n  let unused = 1\n  Nil\n}\n').warnings[0] ?? '');
    expect(warning).toEqual([{ severity: 'warning', title: 'Unused variable', line: 2, column: 7, label: 'This variable is never used', hint: 'You can ignore it with an underscore: `_unused`.' }]);
  });

  it('should hide an unused variable a script line binds, and keep one a function binds', () => {
    const { diagnostics, error } = check('let unused = 1\nfn f() {\n  let inner = 1\n  Nil\n}\nf()');
    expect(error).toBeUndefined();
    expect(diagnostics).toEqual([
      { line: 3, column: 6, severity: 'warning', source: 'compiler', message: 'Unused variable: This variable is never used\nHint: You can ignore it with an underscore: `_inner`.' },
    ]);
  });

  it("should not warn that a top-level expression's value is unused: the tab shows it", () => {
    expect(check('import gleam/list\nlist.find([1], fn(x) { x > 0 })').diagnostics).toEqual([]);
  });

  it("should put an error on the tab's line, without the wrapper's code in its text", () => {
    const { error, diagnostics } = check('let a = 1\nfn f() { 1 }\nlet b = a + "x"\nb');
    expect(error).toMatchObject({ kind: 'syntax', name: 'Gleam', line: 3, column: 12 });
    expect(error?.message).toBe('Type mismatch\nThe + operator expects arguments of this type: Int\nBut this argument has this type: String\nHint: Strings can be joined using the `<>` operator.');
    expect(JSON.stringify(diagnostics)).not.toContain(PROBE_FUNCTION);
  });

  it("should say why a function cannot see a script line's variable", () => {
    const { error } = check('let x = 1\nfn f() { x }\nf()');
    expect(error).toMatchObject({ line: 2 });
    expect(error?.message).toContain('Hint: Script lines run inside a generated main, so a function of the tab cannot see `x`: pass it as an argument.');
  });

  it('should point an Erlang-only external on JavaScript to Gleam · BEAM', () => {
    const { error } = check('@external(erlang, "lists", "reverse")\nfn reverse(xs: List(a)) -> List(a)\nreverse([1])');
    expect(error?.message).toMatch(/^Unsupported target\n/);
    expect(error?.message).toContain('Hint: This code needs an external the JavaScript target has no implementation of: switch the tab to Gleam · BEAM.');
  });

  it('should point a JavaScript-only external on the BEAM to Gleam · JavaScript', () => {
    const { error } = check('@external(javascript, "./x.mjs", "f")\nfn f() -> Int\nf()', 'erlang');
    expect(error).toMatchObject({ kind: 'syntax', name: 'Gleam', line: 3 });
    expect(error?.message).toContain('Hint: This code needs an external the Erlang target has no implementation of: switch the tab to Gleam · JavaScript.');
  });

  it('should point gleam_erlang on JavaScript to Gleam · BEAM, where it compiles', () => {
    const source = 'import gleam/erlang/process\nprocess.self()';
    const { error } = check(source);
    expect(error).toMatchObject({ line: 1 });
    expect(error?.message).toContain('Hint: gleam_erlang and gleam_otp run on the BEAM only: switch the tab to Gleam · BEAM.');
    expect(check(source, 'erlang')).toEqual({ diagnostics: [] });
  });

  // A module neither vendored nor installed is most likely in a Hex package:
  // gleam/x in gleam_x, anything else in the package of its first part.
  it('should point a module nothing provides to the Packages panel, with a guess at its package, on both targets', () => {
    for (const target of ['javascript', 'erlang'] as const) {
      expect(check('import gleam/json\njson.null()', target).error?.message).toBe(
        'Unknown module\nNo module has been found with the name `gleam/json`.\nHint: Install its package in the Packages panel: likely gleam_json.',
      );
    }
    expect(check('import lustre/element/html\nhtml.div([], [])').error?.message).toContain('Hint: Install its package in the Packages panel: likely lustre.');
  });
});
