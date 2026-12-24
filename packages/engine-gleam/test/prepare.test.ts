import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { loadGleamCompiler } from '../src/compiler.ts';
import type { CompileTarget, GleamCompiler } from '../src/compiler.ts';
import { COMPILER_GONE } from '../src/compiler-service.ts';
import { prepareRun } from '../src/prepare.ts';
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

/** The run error of code the script parser cannot read, through the real parser and compiler. */
async function syntaxError(source: string, target: CompileTarget = 'javascript') {
  const prepared = await prepareRun(source, { parser, compile: async (module, to) => compiler.compile(module, to), target });
  if (!prepared || prepared.ok) throw new Error('the code was expected not to parse');
  return prepared.error;
}

describe('Gleam code that does not parse', () => {
  it("should say what the compiler says about a binding without let inside a tab's main", async () => {
    const error = await syntaxError('import gleam/int\n\npub fn main() {\n  let answer = int.add(20, 22)\n  some = 10\n  some\n}\n');
    expect(error).toMatchObject({ kind: 'syntax', name: 'Gleam', line: 5, column: 7 });
    expect(error.message).toBe("Syntax error: There must be a 'let' to bind variable to value\nSee: https://tour.gleam.run/basics/assignments/\nHint: Use let for binding.");
  });

  it('should say the same about a script line, on its line of the tab', async () => {
    const error = await syntaxError('let a = 1\nsome = 10\nsome');
    expect(error).toMatchObject({ line: 2, column: 5 });
    expect(error.message).toMatch(/^Syntax error: There must be a 'let' to bind variable to value\n/);
  });

  it('should find a script line after imports and functions of the tab', async () => {
    const error = await syntaxError('import gleam/int\n\nfn double(x) { x * 2 }\nlet a = int.add(1, double(2));\na', 'erlang');
    expect(error).toMatchObject({ line: 4, column: 29 });
    expect(error.message).toMatch(/^Syntax error: Remove this semicolon\nHint: Semicolons used to be whitespace/);
  });

  it('should find an error inside a function of a script tab', async () => {
    const error = await syntaxError('let a = 1\nfn f() {\n  b = 2\n}\na');
    expect(error).toMatchObject({ line: 3 });
    expect(error.message).toMatch(/^Syntax error: There must be a 'let'/);
  });

  it('should name a character Gleam has no use for', async () => {
    const error = await syntaxError('`let a = 1` ⏎ `b`');
    expect(error).toMatchObject({ line: 1, column: 0 });
    expect(error.message).toBe("Syntax error: I can't figure out what to do with this character\nHint: Is it a typo?");
  });

  it("should count the column in the tab's UTF-16 units after a character written with two", async () => {
    const error = await syntaxError('let s = "😀";\ns');
    expect(error).toMatchObject({ line: 1, column: 12 });
  });

  it('should say what is missing after a dot, which the compiler reads on past', async () => {
    const field = await syntaxError('import gleam/list\nlet users = [1]\nusers |> list.map(fn(u) { u. })');
    expect(field).toMatchObject({ line: 3, message: 'A name is missing after `u.`' });

    expect(await syntaxError('import gleam/list\nlist.')).toMatchObject({ line: 2, message: 'A name is missing after `list.`' });
    expect(await syntaxError('import gleam/list\nlist.\nlet a = 1')).toMatchObject({ line: 2, message: 'A name is missing after `list.`' });
    expect(await syntaxError('fn f(x) {\n  x.\n}\nf(1)', 'erlang')).toMatchObject({ line: 2, message: 'A name is missing after `x.`' });
  });

  it('should keep its own words where the compiler points past the end of the tab', async () => {
    const error = await syntaxError('let a = [1, 2');
    expect(error).toMatchObject({ kind: 'syntax', name: 'Gleam', message: 'The code ends before it is complete', line: 1 });
  });
});

describe('a compiler that is gone', () => {
  it.each(['40 + 2', 'let a = 1\nsome = 10'])('should be a failure of the run, not an error in the code: %j', async (source) => {
    const prepared = await prepareRun(source, { parser, compile: async () => ({ ok: false, error: COMPILER_GONE, warnings: [] }), target: 'javascript' });
    expect(prepared).toMatchObject({ ok: false, error: { kind: 'runtime', message: expect.stringContaining(COMPILER_GONE) }, diagnostics: [] });
    expect(prepared && !prepared.ok && prepared.error.line).toBeUndefined();
  });
});
