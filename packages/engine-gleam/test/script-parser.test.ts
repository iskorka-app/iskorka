import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';

import { loadScriptParser } from '../src/script-parser.ts';
import type { ScriptItem, ScriptParser } from '../src/script-parser.ts';
import { vendorPaths } from '../src/vendor.ts';

let parser: ScriptParser;

beforeAll(async () => {
  parser = await loadScriptParser();
});

function items(source: string): ScriptItem[] {
  const parsed = parser.parse(source);
  if (!parsed.ok) throw new Error(`no parse, stopped at ${parsed.offset}`);
  return parsed.items;
}

const texts = (source: string): string[] => items(source).map(({ start, end }) => source.slice(start, end));

// Recent Gleam syntax, one sample per construct the parser must read.
const SYNTAX: Record<string, string> = {
  echo_with_message: 'pub fn main() {\n  echo 1 as "one"\n  [1] |> echo\n}\n',
  assert_with_message: 'pub fn main() {\n  assert 1 == 1 as "math"\n}\n',
  let_assert_with_message: 'pub fn main() {\n  let assert Ok(x) = Ok(1) as "boom"\n  x\n}\n',
  use_expression: 'import gleam/result\npub fn main() {\n  use x <- result.try(Ok(1))\n  Ok(x)\n}\n',
  label_shorthand: 'pub type U { U(name: String) }\npub fn main() {\n  let name = "a"\n  U(name:)\n}\n',
  record_update: 'pub type U { U(a: Int, b: Int) }\npub fn main() {\n  let u = U(1, 2)\n  U(..u, b: 3)\n}\n',
  bit_array: 'pub fn main() {\n  <<1, 2:size(4), "a":utf8>>\n}\n',
  todo_panic_as: 'pub fn f() { todo as "later" }\npub fn g() { panic as "no" }\n',
  external_fn: '@external(javascript, "./x.mjs", "y")\npub fn y(a: Int) -> Int\n',
  const_and_alias: 'pub const xs = [1, 2]\npub type Pair = #(Int, Int)\n',
  number_literals: 'pub fn main() {\n  #(1_000, 0xFF, 0b10, 0o7, 1.5e3, -1)\n}\n',
  tuple_access_nested: 'pub fn main() {\n  let t = #(#(1, 2), 3)\n  t.0.1\n}\n',
  case_guards_alternatives: 'pub fn main() {\n  case 1, 2 {\n    1, _ | 2, _ if 1 > 0 -> 1\n    _, _ -> 0\n  }\n}\n',
  string_prefix_pattern: 'pub fn main() {\n  case "ab" {\n    "a" as p <> rest -> p <> rest\n    _ -> ""\n  }\n}\n',
  deprecated_attribute: '@deprecated("no")\npub fn old() { 1 }\n',
  internal_attribute: '@internal\npub fn hidden() { 1 }\n',
  fn_capture: 'import gleam/list\npub fn main() {\n  list.map([1], add(_, 1))\n}\nfn add(a, b) { a + b }\n',
};

describe('Gleam script parser', () => {
  it('should give every top-level item of a script in source order, with its kind', () => {
    const source = [
      'import gleam/list',
      'pub type User { User(name: String) }',
      'type Pair = #(Int, Int)',
      'const limit = 3',
      'fn twice(x) { x * 2 }',
      'let xs = list.map([1, 2], twice)',
      'let assert [first, ..] = xs',
      'use x <- list.each(xs)',
      'assert first == 2',
      'twice(first)',
    ].join('\n');
    expect(items(source).map(({ kind }) => kind)).toEqual(['import', 'custom-type', 'type-alias', 'constant', 'function', 'let', 'let-assert', 'use', 'assert', 'expression']);
    expect(texts(source).slice(0, 2)).toEqual(['import gleam/list', 'pub type User { User(name: String) }']);
  });

  it('should count spans in UTF-16 code units, as the editor does', () => {
    const source = 'let s = "привет🎉"\nlet n = 1';
    const [first, second] = items(source);
    expect(first?.end).toBe(source.indexOf('\n'));
    expect(second?.start).toBe(source.indexOf('let n'));
    expect(texts(source)).toEqual(['let s = "привет🎉"', 'let n = 1']);
  });

  it('should split statements across lines where the compiler does', () => {
    expect(texts('x\n-1')).toEqual(['x', '-1']);
    expect(texts('f\n(1)')).toEqual(['f\n(1)']);
    expect(texts('[1]\n|> fn(a) { a }')).toEqual(['[1]\n|> fn(a) { a }']);
    expect(texts('x\n.0')).toEqual(['x\n.0']);
  });

  it.each(Object.entries(SYNTAX))('should parse current syntax: %s', (_name, source) => {
    expect(parser.parse(source).ok).toBe(true);
  });

  it.each([
    'case a { 1->2 }',
    'case a { x->2 }',
    'case a { 1.0->2 }',
    'case a { 0xF->2 }',
    'case a { 1.0e3->2 }',
    'case a { 1.->2 }',
    'case a { _->2 }',
    'case a { Some(x)->x None->2 }',
    'fn(a: Int)->Int { a }',
    'x-.y',
    '1.0-.2.0',
    '1-1',
    'a-1',
    'a-b',
    'a--1',
    '0xF-1',
    '0xf-0x1',
    '0b11-1',
    '0o7-1',
    '0xF-.1',
    '-0xF-1',
  ])('should read %s, written without spaces, as with them', (source) => {
    expect(texts(source)).toEqual([source]);
  });

  it('should parse every module of the stdlib as a script', () => {
    const modules = readdirSync(vendorPaths.stdlibSources, { recursive: true }).filter((file) => String(file).endsWith('.gleam'));
    expect(modules.length).toBeGreaterThan(15);
    const failed = modules.filter((file) => !parser.parse(readFileSync(path.join(vendorPaths.stdlibSources, String(file)), 'utf8')).ok);
    expect(failed).toEqual([]);
  });

  it('should say where a script stops parsing, and when it ends too soon', () => {
    expect(parser.parse('let x = 1\nlet = 2')).toEqual({ ok: false, offset: 'let x = 1\nlet '.length });
    expect(parser.parse('let x =')).toEqual({ ok: false, offset: null });
  });

  it('should not let an attribute stand before a statement', () => {
    expect(parser.parse('@deprecated("no")\n1 + 1').ok).toBe(false);
  });
});
