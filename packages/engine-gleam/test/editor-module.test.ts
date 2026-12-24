import { beforeAll, describe, expect, it } from 'vitest';

import { editorModule } from '../src/editor-module.ts';
import type { EditorPosition } from '../src/editor-module.ts';
import { loadScriptParser } from '../src/script-parser.ts';
import type { ScriptParser } from '../src/script-parser.ts';

/** Source with `|@` where the cursor is, as the source and its position. */
function atCursor(marked: string): { source: string; position: EditorPosition } {
  const at = marked.indexOf('|@');
  const before = marked.slice(0, at).split('\n');
  return { source: marked.replace('|@', ''), position: { line: before.length - 1, character: before.at(-1)?.length ?? 0 } };
}

const moduleAt = (marked: string) => {
  const { source, position } = atCursor(marked);
  return editorModule(source, position);
};

describe('a script as a module for the language server', () => {
  let parser: ScriptParser;
  beforeAll(async () => {
    parser = await loadScriptParser();
  });

  it('should keep definitions outside main and put the statements inside, in their order', () => {
    const { text } = moduleAt('import gleam/list\nlet a = 1|@\npub type T {\n  T\n}\nlist.map([a], fn(x) {\n  x\n})\n');

    expect(text).toBe('import gleam/list\npub type T {\n  T\n}\npub fn main() {\nlet a = 1\nlist.map([a], fn(x) {\n  x\n})\n\n}\n');
  });

  it('should split a script that parses as the parser of the runs does', () => {
    const source = [
      'import gleam/list',
      '',
      '// a comment before a type',
      'pub type User {',
      '  User(name: String)',
      '}',
      'const limit = 3',
      'let users = [User("Ann")]',
      '@external(javascript, "./x.mjs", "x")',
      'fn outside() -> Int',
      'users',
      '|> list.map(fn(u) {',
      '  // inside',
      '  u.name',
      '})',
      'fn(x) { x }',
      'use x <- list.map([1])',
      'x + limit',
      '',
    ].join('\n');
    const parsed = parser.parse(source);
    if (!parsed.ok) throw new Error('the script should parse');
    const module = editorModule(source, { line: 0, character: 0 });
    const mainLine = module.text.split('\n').indexOf('pub fn main() {');

    for (const item of parsed.items) {
      const line = source.slice(0, item.start).split('\n').length - 1;
      const isStatement = ['let', 'let-assert', 'use', 'assert', 'expression'].includes(item.kind);
      expect([source.split('\n')[line], module.toModule(line) > mainLine]).toEqual([source.split('\n')[line], isStatement]);
    }
  });

  it('should map every line of the tab to the module and back, and lines of its own to none', () => {
    const module = moduleAt('let a = 1\nimport gleam/int\n|@\nfn f() {\n  1\n}\nint.add(a, 2)');

    for (let line = 0; line < 7; line += 1) expect(module.toSource(module.toModule(line))).toBe(line);
    const own = module.text.split('\n').flatMap((_, line) => (module.toSource(line) === null ? [line] : []));
    expect(own.map((line) => module.text.split('\n')[line])).toEqual(['pub fn main() {', '}', '']);
  });

  it('should leave a tab with a pub fn main as the module it is', () => {
    const source = 'import gleam/io\n\npub fn main() {\n  io.println("a")\n}\n';
    const module = editorModule(source, { line: 3, character: 5 });

    expect(module.text).toBe(source);
    expect([module.toModule(3), module.toSource(3)]).toEqual([3, 3]);
  });

  it('should name something after a dot with no name yet', () => {
    expect(moduleAt('import gleam/list\nlist.|@').text).toContain('\nlist.x\n');
    expect(moduleAt('int.|@\nlist.\nlet a = 1.').text).toContain('\nlist.x\nlet a = 1.\n');
    expect(moduleAt('import gleam/list\nlist.|@map([1], f)').text).toContain('\nlist.map([1], f)\n');
  });

  it('should name the module of an import with no name yet', () => {
    expect(moduleAt('import |@').text).toMatch(/^import x\n/);
    expect(moduleAt('import gleam/|@\nlet a = 1').text).toMatch(/^import gleam\/x\n/);
    expect(moduleAt('import gleam/list.{|@').text).toMatch(/^import gleam\/list\.\{\}\n/);
  });

  it('should close the brackets an item leaves open, after the cursor and before a comment', () => {
    expect(moduleAt('users |> list.map(fn(u) { u.|@').text).toContain('\nusers |> list.map(fn(u) { u.x})\n');
    expect(moduleAt('int.add(1, |@').text).toContain('\nint.add(1, )\n');
    expect(moduleAt('fn f(a) {\n  a\n\nint.|@').text).toContain('fn f(a) {\n  a}\n');
    expect(moduleAt('echo(1 // one (\nint.|@').text).toContain('\necho(1) // one (\n');
  });

  it('should not count brackets in strings and comments', () => {
    expect(moduleAt('echo "(\\"{"\n1|@').text).toContain('\necho "(\\"{"\n');
  });

  it('should give a line left without its value one, so the lines around it still read', () => {
    expect(moduleAt('int.|@\nlet a =\nlet b = 2').text).toContain('\nlet a = todo\n');
    expect(moduleAt('int.|@\na\n|>').text).toContain('\n|> todo\n');
  });

  it('should put an empty line with the cursor inside main, or in the item still open above it', () => {
    expect(moduleAt('import gleam/list\n|@\nfn f() {\n  1\n}').text).toBe('import gleam/list\nfn f() {\n  1\n}\npub fn main() {\n\nNil\n}\n');
    expect(moduleAt('list.map(\n  |@\nlet b = 1').text).toContain('\nlist.map(\n  )\nlet b = 1\n');
  });

  it('should read lines ended as on Windows', () => {
    const { source, position } = atCursor('import gleam/list\r\nlist.|@\r\n');
    const module = editorModule(source, position);

    expect(module.text).toBe('import gleam/list\npub fn main() {\nlist.x\n\n}\n');
  });
});
