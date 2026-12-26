import { readFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { formatGleam } from '../src/format.ts';
import { hostGleamPath } from '../src/native-gleam.ts';
import { wrapScript } from '../src/script-mode.ts';
import { loadScriptParser } from '../src/script-parser.ts';
import type { ScriptParser } from '../src/script-parser.ts';
import { scanSource } from '../src/source-scan.ts';
import { vendorPaths } from '../src/vendor.ts';

// The real `gleam format` of the host's gleam.

let parser: ScriptParser;
beforeAll(async () => {
  parser = await loadScriptParser();
});

const format = (source: string) => formatGleam(source, { gleam: hostGleamPath(), parser });

async function formatted(source: string): Promise<string> {
  const result = await format(source);
  if (!result.ok) throw new Error(result.error);
  return result.code;
}

/** What the runs read of a tab, in order: its items, and the kind of each value shown. */
function readByRuns(source: string) {
  const parsed = parser.parse(source);
  if (!parsed.ok) throw new Error(`no parse, stopped at ${parsed.offset}:\n${source}`);
  const { probes, diagnostics } = wrapScript(source, parsed);
  return { items: parsed.items.map(({ kind, name }) => ({ kind, name })), probes: probes.map(({ kind }) => kind), diagnostics: diagnostics.length };
}

const commentsIn = (source: string): string[] => scanSource(source).comments.map(({ start, end }) => source.slice(start, end));

describe('formatting a script', () => {
  it('should keep definitions and statements in their order, statements not indented', async () => {
    const source = 'import gleam/list\nlet a=1\npub fn double(x){x*2}\n// all of them\nlist.map([a],double)\nconst limit=3\na+limit';

    expect(await formatted(source)).toBe(
      'import gleam/list\n\nlet a = 1\n\npub fn double(x) {\n  x * 2\n}\n\n// all of them\nlist.map([a], double)\n\nconst limit = 3\n\na + limit\n',
    );
  });

  it('should keep a //? on the line whose value it shows', async () => {
    const source = 'let a=1 //?\nlist.map([a],fn(x){\nx*2 //? each\n}) //?\n//? on its own\na';

    expect(await formatted(source)).toBe('let a = 1 //?\nlist.map([a], fn(x) {\n  x * 2 //? each\n}) //?\n//? on its own\na\n');
  });

  it('should put the spaces in code written without them', async () => {
    const source = 'let x=1.5\ncase x{1.0->x-.0.5 y->y-.x} //?';

    expect(await formatted(source)).toBe('let x = 1.5\ncase x {\n  1.0 -> x -. 0.5\n  y -> y -. x\n} //?\n');
  });

  it('should put other comments where gleam format does', async () => {
    expect(await formatted('let a=1 // one\n\n\n\n// two\na\n// end')).toBe('let a = 1\n// one\n\n// two\na\n// end\n');
  });

  it('should leave the lines of a string as they are', async () => {
    const source = 'let a="x\n  y // no\n//? z\n\n"\na';

    expect(await formatted(source)).toBe('let a =\n  "x\n  y // no\n//? z\n\n"\na\n');
  });

  it('should add nothing after a use that ends the statements', async () => {
    expect(await formatted('use x<-list.map([1])\nfn f(){1}\nuse y<-list.map([2])')).toBe('use x <- list.map([1])\n\nfn f() {\n  1\n}\n\nuse y <- list.map([2])\n');
  });

  it('should keep a doc comment above a statement in its place', async () => {
    expect(await formatted('//// tab\nlet a=1\n/// doc\na\nfn f(){1}\n/// more\nf()')).toBe('//// tab\nlet a = 1\n/// doc\na\n\nfn f() {\n  1\n}\n\n/// more\nf()\n');
  });

  it('should keep letters outside ASCII and line breaks of Windows', async () => {
    expect(await formatted('let имя="é 🎉"\r\nимя'.replaceAll('имя', 'name'))).toBe('let name = "é 🎉"\r\nname\r\n');
  });

  it('should change nothing in formatted code, and what the runs read of any code stays the same', async () => {
    const samples = [
      'import gleam/io\nimport gleam/int\nio.println("a")\necho 1 as "one"\nassert 1==1\nlet assert Ok(a)=Ok(1) as "no" //?\n{1+2}*a',
      'let a={ 1 //?\n}\ncase a { 1 ->{ 2 //?\n} _ ->3 }\n[1, //?\n2]',
      '@external(javascript,"./x.mjs","x")\nfn o()->Int\n\ntype T{T(a:Int)}\nT(1).a\n|> fn(x){x} //?',
      'case 1 {\n1 //? one\n| 2 -> 3\n_ -> 4\n}',
      '"a" //?\n\n\nfn f() {\n1 //?\n}\n// tail //?\n',
    ];
    for (const source of samples) {
      const code = await formatted(source);
      expect(readByRuns(code)).toEqual(readByRuns(source));
      expect(commentsIn(code)).toEqual(commentsIn(source));
      expect(await formatted(code)).toBe(code);
    }
  });

  it('should format the body of a stdlib function as a script', async () => {
    const source = readFileSync(path.join(vendorPaths.erlangSources, 'gleam', 'uri.gleam'), 'utf8');
    const parsed = parser.parse(source);
    if (!parsed.ok) throw new Error('the stdlib should parse');
    const bodies = parsed.items.flatMap((item) => (item.kind === 'function' ? [/\{\n([\s\S]*)\n\}$/.exec(source.slice(item.start, item.end))?.[1]] : [])).filter((body) => body !== undefined);
    expect(bodies.length).toBeGreaterThan(20);
    for (const body of bodies) {
      const code = await formatted(body);
      expect(readByRuns(code)).toEqual(readByRuns(body));
      expect(await formatted(code)).toBe(code);
    }
  });
});

describe('formatting a module', () => {
  it('should format code with its own main as gleam format does, but for //?', async () => {
    expect(await formatted('pub fn main(){\nlet a=1 //?\na // last\n}')).toBe('pub fn main() {\n  let a = 1 //?\n  a\n  // last\n}\n');
  });

  it('should leave an empty tab as it is', async () => {
    expect(await formatted('')).toBe('');
    expect(await formatted('// only this\n')).toBe('// only this\n');
  });
});

describe('code that cannot be formatted', () => {
  afterEach(() => vi.unstubAllEnvs());

  it('should say what is wrong when the environment asks for colours', async () => {
    vi.stubEnv('FORCE_COLOR', '1');

    expect(await format('let = 2')).toEqual({ ok: false, error: 'Syntax error: I was not expecting this (line 1)' });
  });

  it("should say what is wrong, on the tab's line", async () => {
    expect(await format('let a = 1\nfn f() { 1 }\nlet = 2')).toEqual({ ok: false, error: 'Syntax error: I was not expecting this (line 3)' });
  });

  it('should say so when gleam does not start', async () => {
    const result = await formatGleam('1', { gleam: '/no/such/gleam', parser });

    expect(result).toMatchObject({ ok: false, error: expect.stringContaining('gleam did not start') });
  });
});
