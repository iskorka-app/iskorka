import { describe, expect, it } from 'vitest';

import type { Entry, ValueNode } from '@iskorka/engine-protocol';

import { entryTokens, formatEntry, formatTopLevel, formatValue, isHiddenEntry, valueTokens } from '../src/renderer/src/output/format-value.ts';

const num = (value: number): ValueNode => ({ kind: 'number', value: String(value) });
const str = (value: string): ValueNode => ({ kind: 'string', value });

describe('formatValue', () => {
  it.each<[string, ValueNode, string]>([
    ['undefined', { kind: 'undefined' }, 'undefined'],
    ['negative zero', { kind: 'number', value: '-0' }, '-0'],
    ['bigint', { kind: 'bigint', value: '10' }, '10n'],
    ['nested string', str('a'), "'a'"],
    ['symbol', { kind: 'symbol', description: 'tag' }, 'Symbol(tag)'],
    ['function', { kind: 'function', name: 'next' }, 'ƒ next()'],
    ['async generator name', { kind: 'function', name: 'pump', isAsync: true, isGenerator: true }, 'async ƒ* pump()'],
    ['class', { kind: 'function', name: 'Widget', isClass: true }, 'class Widget'],
    ['invalid date', { kind: 'date', iso: null }, 'Invalid Date'],
    ['regexp', { kind: 'regexp', source: 'a+', flags: 'g' }, '/a+/g'],
    ['error', { kind: 'error', name: 'TypeError', message: 'bad' }, 'TypeError: bad'],
    ['getter', { kind: 'getter' }, '(…)'],
    ['circular', { kind: 'circular' }, '[Circular]'],
    ['opaque', { kind: 'opaque', typeName: 'WeakMap' }, 'WeakMap {…}'],
    [
      'an element with attributes and text',
      { kind: 'node', nodeType: 1, name: 'h1', attributes: [{ name: 'class', value: 'title' }], text: 'Hi', childCount: 1 },
      '<h1 class="title">Hi</h1>',
    ],
    ['an element with children to open', { kind: 'node', nodeType: 1, name: 'ul', childCount: 3, handle: 4 }, '<ul>…</ul>'],
    ['an empty element', { kind: 'node', nodeType: 1, name: 'div', childCount: 0 }, '<div></div>'],
    ['a void element', { kind: 'node', nodeType: 1, name: 'img', attributes: [{ name: 'src', value: 'a.png' }], childCount: 0 }, '<img src="a.png">'],
    ['a text node', { kind: 'node', nodeType: 3, name: '#text', text: 'say "hi"', childCount: 0 }, '"say \\"hi\\""'],
    ['a comment', { kind: 'node', nodeType: 8, name: '#comment', text: ' note ', childCount: 0 }, '<!-- note -->'],
    ['a document', { kind: 'node', nodeType: 9, name: '#document', childCount: 2, handle: 1 }, '#document'],
    ['a doctype', { kind: 'node', nodeType: 10, name: 'html', childCount: 0 }, '<!DOCTYPE html>'],
  ])('should format %s', (_name, node, text) => {
    expect(formatValue(node)).toBe(text);
  });

  it('should format arrays, class instances and collapsed objects', () => {
    expect(formatValue({ kind: 'array', length: 3, items: [num(2), num(4), num(6)] })).toBe('[2, 4, 6]');
    expect(
      formatValue({ kind: 'object', typeName: 'Point', size: 2, properties: [{ key: 'x', value: num(1) }, { key: 'y', value: num(2) }] }),
    ).toBe('Point { x: 1, y: 2 }');
    expect(formatValue({ kind: 'object', size: 1, properties: [{ key: 'a-b', value: { kind: 'object', size: 3 } }] })).toBe("{ 'a-b': {…} }");
    expect(formatValue({ kind: 'object', size: 0, properties: [] })).toBe('{}');
  });

  it('should say how many items were cut', () => {
    expect(formatValue({ kind: 'array', length: 150, items: [num(0)] })).toBe('[0, …149 more]');
    expect(formatValue({ kind: 'array', typeName: 'Uint8Array', length: 2, items: [num(1), num(2)] })).toBe('Uint8Array(2) [1, 2]');
  });

  it('should format Map and Set with their sizes', () => {
    expect(formatValue({ kind: 'map', size: 1, entries: [{ key: str('a'), value: num(1) }] })).toBe("Map(1) {'a' => 1}");
    expect(formatValue({ kind: 'set', size: 2, items: [num(1), num(2)] })).toBe('Set(2) {1, 2}');
    expect(formatValue({ kind: 'map', size: 5 })).toBe('Map(5) {…}');
  });
});

describe('entries', () => {
  it('should show a top-level string without quotes and note how much was cut', () => {
    expect(formatTopLevel(str('done'))).toBe('done');
    expect(formatTopLevel({ kind: 'string', value: 'ab', length: 10 })).toBe('ab… (+8 chars)');
  });

  it('should join console arguments with spaces', () => {
    const entry: Entry = { line: 1, source: 'console', level: 'log', args: [str('hi'), num(2), { kind: 'array', length: 1, items: [str('x')] }] };
    expect(formatEntry(entry)).toBe("hi 2 ['x']");
  });

  it('should hide undefined auto-log values unless Show Undefined is on', () => {
    expect(isHiddenEntry({ line: 1, source: 'auto-log', value: { kind: 'undefined' } })).toBe(true);
    expect(isHiddenEntry({ line: 1, source: 'magic-comment', value: { kind: 'undefined' } })).toBe(false);
    expect(isHiddenEntry({ line: 1, source: 'auto-log', value: { kind: 'undefined' } }, true)).toBe(false);
  });
});

describe('valueTokens', () => {
  it('should tag keys, strings, numbers and constants and leave punctuation plain', () => {
    const node: ValueNode = { kind: 'object', size: 3, properties: [{ key: 'name', value: str('x') }, { key: 'count', value: num(1) }, { key: 'done', value: { kind: 'boolean', value: true } }] };
    expect(valueTokens(node)).toEqual([
      { text: '{ ' },
      { text: 'name', kind: 'property' },
      { text: ': ' },
      { text: "'x'", kind: 'string' },
      { text: ', ' },
      { text: 'count', kind: 'property' },
      { text: ': ' },
      { text: '1', kind: 'number' },
      { text: ', ' },
      { text: 'done', kind: 'property' },
      { text: ': ' },
      { text: 'true', kind: 'constant' },
      { text: ' }' },
    ]);
  });

  it('should mark type names, functions and what the preview left out', () => {
    const node: ValueNode = {
      kind: 'map',
      size: 3,
      entries: [{ key: str('run'), value: { kind: 'function', name: 'go', isAsync: true, isGenerator: false, isClass: false } }],
    };
    expect(valueTokens(node)).toEqual([
      { text: 'Map(3)', kind: 'type' },
      { text: ' {' },
      { text: "'run'", kind: 'string' },
      { text: ' => ' },
      { text: 'async ƒ', kind: 'keyword' },
      { text: ' ' },
      { text: 'go', kind: 'function' },
      { text: '(), ' },
      { text: '…2 more', kind: 'muted' },
      { text: '}' },
    ]);
  });

  it('should keep the cut part of a long string apart from its text', () => {
    expect(valueTokens({ kind: 'string', value: 'abc', length: 10 })).toEqual([
      { text: "'abc", kind: 'string' },
      { text: '… (+7 chars)', kind: 'muted' },
      { text: "'", kind: 'string' },
    ]);
  });
});

describe('entryTokens', () => {
  it('should leave a top-level string uncoloured and colour the values after it', () => {
    const entry: Entry = { line: 1, source: 'console', level: 'log', args: [str('items'), num(3)] };
    expect(entryTokens(entry)).toEqual([{ text: 'items ' }, { text: '3', kind: 'number' }]);
  });

  it('should format an entry once and give the same tokens and text on every call', () => {
    const entry: Entry = { line: 1, source: 'auto-log', value: { kind: 'array', length: 2, items: [num(1), num(2)] } };
    expect(entryTokens(entry)).toBe(entryTokens(entry));
    expect(formatEntry(entry)).toBe('[1, 2]');
  });
});

// Values of an Elixir tab as Elixir's inspect writes them.
describe('Elixir notation', () => {
  const atom = (text: string): ValueNode => ({ kind: 'atom', text });
  const tuple = (...items: ValueNode[]): ValueNode => ({ kind: 'tuple', size: items.length, items });
  const elixir = (node: ValueNode): string => formatValue(node, 'elixir');

  it.each<[string, ValueNode, string]>([
    ['nil', { kind: 'null' }, 'nil'],
    ['a boolean', { kind: 'boolean', value: true }, 'true'],
    ['an atom', atom(':ok'), ':ok'],
    ['a module', atom('String'), 'String'],
    ['a float', { kind: 'number', value: '1.0' }, '1.0'],
    ['a tuple', tuple(atom(':ok'), num(1)), '{:ok, 1}'],
    ['an empty tuple', { kind: 'tuple', size: 0, items: [] }, '{}'],
    ['a tuple left to open', { kind: 'tuple', size: 3, handle: 2 }, '{…}'],
    ['a string with escapes', str('say "hi"\n#{x}\\'), '"say \\"hi\\"\\n\\#{x}\\\\"'],
    ['a cut string', { kind: 'string', value: 'ab', length: 10 }, '"ab… (+8 chars)"'],
    ['a big binary', { kind: 'string', value: 'ab', byteLength: 2_000_000 }, '"ab… (2000000 bytes)"'],
    ['bytes', { kind: 'bytes', byteLength: 2, items: [num(255), num(0)] }, '<<255, 0>>'],
    ['cut bytes', { kind: 'bytes', byteLength: 300, items: [num(1)] }, '<<1, …299 more>>'],
    ['a list', { kind: 'array', length: 2, items: [num(1), str('a')] }, '[1, "a"]'],
    ['an improper list', { kind: 'array', typeName: 'ImproperList', length: 3, items: [num(1), num(2), num(3)] }, '[1, 2 | 3]'],
    ['a charlist', { kind: 'array', hint: 'charlist', length: 2, items: [num(104), num(105)] }, '~c"hi"'],
    [
      'a keyword list',
      { kind: 'array', hint: 'keyword', length: 2, items: [tuple(atom(':a'), num(1)), tuple(atom(':"b c"'), num(2))] },
      '[a: 1, "b c": 2]',
    ],
    ['a map with atom keys', { kind: 'map', size: 2, entries: [{ key: atom(':a'), value: num(1) }, { key: atom(':b'), value: str('x') }] }, '%{a: 1, b: "x"}'],
    ['a map with other keys', { kind: 'map', size: 2, entries: [{ key: atom(':a'), value: num(1) }, { key: str('b'), value: num(2) }] }, '%{:a => 1, "b" => 2}'],
    ['a map left to open', { kind: 'map', size: 4, handle: 1 }, '%{…}'],
    ['a MapSet', { kind: 'set', typeName: 'MapSet', size: 2, items: [num(1), num(2)] }, 'MapSet.new([1, 2])'],
    [
      'a struct',
      { kind: 'object', typeName: 'URI', size: 2, properties: [{ key: 'scheme', value: str('https') }, { key: 'port', value: num(443) }] },
      '%URI{scheme: "https", port: 443}',
    ],
    ['a cut struct', { kind: 'object', typeName: 'URI', size: 9, properties: [{ key: 'port', value: num(443) }] }, '%URI{port: 443, …8 more}'],
    ['a struct with its own inspect', { kind: 'object', typeName: 'Range', size: 3, repr: '1..3', properties: [] }, '1..3'],
    ['a PID', { kind: 'ref', typeName: 'PID', text: '#PID<0.110.0>' }, '#PID<0.110.0>'],
    ['a regex', { kind: 'regexp', source: 'a+', flags: 'i' }, '~r/a+/i'],
    ['an exception', { kind: 'error', name: 'RuntimeError', message: 'boom' }, '%RuntimeError{message: "boom"}'],
    ['a function', { kind: 'function', name: '&String.upcase/1' }, '&String.upcase/1'],
    ['a bitstring', { kind: 'opaque', typeName: 'Bitstring(3 bits)' }, 'Bitstring(3 bits)'],
  ])('should write %s', (_name, node, text) => {
    expect(elixir(node)).toBe(text);
  });

  it("should quote a line's string value as iex does and leave printed text as it is", () => {
    expect(formatEntry({ line: 1, source: 'auto-log', value: str('nil') }, 'elixir')).toBe('"nil"');
    expect(formatEntry({ line: 1, source: 'console', level: 'log', args: [str('hello'), tuple(atom(':ok'))] }, 'elixir')).toBe('hello {:ok}');
  });

  it('should write the term IO.inspect and dbg show as a value after their printed label', () => {
    expect(formatEntry({ line: 1, source: 'console', level: 'log', value: str('hi') }, 'elixir')).toBe('"hi"');
    expect(formatEntry({ line: 1, source: 'console', level: 'log', args: [str('label:')], value: str('hi') }, 'elixir')).toBe('label: "hi"');
    expect(formatEntry({ line: 2, source: 'console', level: 'debug', args: [str('x * 21 #=>')], value: num(42) }, 'elixir')).toBe('x * 21 #=> 42');
  });

  it('should keep the JS and Elixir texts of one entry apart', () => {
    const entry: Entry = { line: 1, source: 'auto-log', value: { kind: 'array', length: 1, items: [str('a')] } };
    expect(formatEntry(entry, 'elixir')).toBe('["a"]');
    expect(formatEntry(entry)).toBe("['a']");
    expect(formatEntry(entry, 'elixir')).toBe('["a"]');
  });

  it('should colour atoms as constants, modules as types and keys as properties', () => {
    expect(valueTokens({ kind: 'map', size: 1, entries: [{ key: atom(':a'), value: atom(':ok') }] }, 'elixir')).toEqual([
      { text: '%{' },
      { text: 'a:', kind: 'property' },
      { text: ' ' },
      { text: ':ok', kind: 'constant' },
      { text: '}' },
    ]);
    expect(valueTokens(atom('Enum'), 'elixir')).toEqual([{ text: 'Enum', kind: 'type' }]);
  });
});

// A Gleam tab's values as string.inspect writes them.
describe("Gleam's notation", () => {
  const gleam = (node: ValueNode): string => formatValue(node, 'gleam');
  const record = (typeName: string, properties: Array<[string, ValueNode]>): ValueNode => ({
    kind: 'object',
    typeName,
    size: properties.length,
    properties: properties.map(([key, value]) => ({ key, value })),
  });

  it.each<[string, ValueNode, string]>([
    ['Nil', { kind: 'undefined' }, 'Nil'],
    ['True', { kind: 'boolean', value: true }, 'True'],
    ['a string with escapes', str('a "b"\n\u001b'), '"a \\"b\\"\\n\\u{1B}"'],
    ['a list', { kind: 'array', length: 2, items: [num(1), num(2)] }, '[1, 2]'],
    ['a cut list', { kind: 'array', length: 3, items: [num(1)] }, '[1, …2 more]'],
    ['a tuple', { kind: 'tuple', size: 2, items: [num(1), str('a')] }, '#(1, "a")'],
    ['a labelled record', record('User', [['name', str('Ann')], ['age', num(3)]]), 'User(name: "Ann", age: 3)'],
    ['a positional record', record('Ok', [['0', num(1)]]), 'Ok(1)'],
    ['a variant without fields', { kind: 'object', typeName: 'None', size: 0 }, 'None'],
    ['a record the preview cut', { kind: 'object', typeName: 'User', size: 2 }, 'User(…)'],
    ['a dict', { kind: 'map', typeName: 'Dict', size: 1, entries: [{ key: str('a'), value: num(1) }] }, 'dict.from_list([#("a", 1)])'],
    ['a set', { kind: 'set', typeName: 'Set', size: 1, items: [num(1)] }, 'set.from_list([1])'],
    ['a bit array', { kind: 'bytes', byteLength: 2, items: [num(1), num(2)] }, '<<1, 2>>'],
    ['a function', { kind: 'object', typeName: 'fn', size: 0, repr: '//fn(a, b) { ... }' }, '//fn(a, b) { ... }'],
  ])('should write %s', (_name, node, text) => {
    expect(gleam(node)).toBe(text);
  });

  it("should keep a top-level string's quotes and show echo's value after its label", () => {
    expect(formatEntry({ line: 1, source: 'auto-log', value: str('ab') }, 'gleam')).toBe('"ab"');
    expect(formatEntry({ line: 1, source: 'console', level: 'log', args: [str('doubled')], value: num(8) }, 'gleam')).toBe('doubled 8');
    expect(formatEntry({ line: 1, source: 'console', level: 'log', args: [str('printed as is')] }, 'gleam')).toBe('printed as is');
  });
});
