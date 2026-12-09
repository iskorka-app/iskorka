import { describe, expect, it } from 'vitest';

import type { Entry, ValueNode } from '@iskorka/engine-protocol';

import { childCount, childPrefix, entryValues, isExpandable, isExpandableEntry, previewChildren } from '../src/renderer/src/output/value-children.ts';

const num = (value: number): ValueNode => ({ kind: 'number', value: String(value) });

describe('value children', () => {
  it('should take children from the preview in expand order', () => {
    const map: ValueNode = { kind: 'map', size: 1, entries: [{ key: { kind: 'string', value: 'a' }, value: num(1) }] };
    expect(previewChildren(map)).toEqual([{ key: { kind: 'string', value: 'a' }, value: num(1) }]);
    expect(previewChildren({ kind: 'array', length: 2, items: [num(1), num(2)] })).toEqual([
      { name: '0', value: num(1) },
      { name: '1', value: num(2) },
    ]);
  });

  it('should count all children even when the preview holds fewer', () => {
    expect(childCount({ kind: 'object', size: 10_000, properties: [], handle: 1 })).toBe(10_000);
  });

  it('should expand a container with a preview or a handle, but not an empty one or a getter', () => {
    expect(isExpandable({ kind: 'object', size: 2, handle: 3 })).toBe(true);
    expect(isExpandable({ kind: 'object', size: 0, properties: [] })).toBe(false);
    expect(isExpandable({ kind: 'getter', handle: 4 })).toBe(false);
    expect(isExpandable(num(1))).toBe(false);
    expect(isExpandableEntry({ line: 1, source: 'console', level: 'log', args: [num(1), { kind: 'array', length: 1, items: [num(2)] }] })).toBe(true);
  });

  it('should label object keys, map keys and set items differently', () => {
    expect(childPrefix({ name: 'a', value: num(1) })).toBe('a: ');
    expect(childPrefix({ key: { kind: 'string', value: 'k' }, value: num(1) })).toBe("'k' => ");
    expect(childPrefix({ value: num(1) })).toBe('');
  });

  it('should give the printed label and the inspected term of a console entry', () => {
    const term: ValueNode = { kind: 'tuple', size: 1, items: [num(1)] };
    const entry: Entry = { line: 1, source: 'console', level: 'log', args: [{ kind: 'string', value: 'label:' }], value: term };
    expect(entryValues(entry)).toEqual([{ kind: 'string', value: 'label:' }, term]);
    expect(isExpandableEntry(entry)).toBe(true);
  });

  it('should label an atom key the Elixir way in an Elixir tab', () => {
    expect(childPrefix({ key: { kind: 'atom', text: ':a' }, value: num(1) }, 'elixir')).toBe('a: ');
    expect(childPrefix({ key: { kind: 'string', value: 'k' }, value: num(1) }, 'elixir')).toBe('"k" => ');
    expect(childPrefix({ key: { kind: 'atom', text: 'String' }, value: num(1) }, 'elixir')).toBe('String => ');
  });

  it('should open tuples and bytes item by item', () => {
    const tuple: ValueNode = { kind: 'tuple', size: 2, items: [num(1), num(2)] };
    expect(previewChildren(tuple)).toEqual([{ name: '0', value: num(1) }, { name: '1', value: num(2) }]);
    expect(childCount({ kind: 'bytes', byteLength: 300, handle: 3 })).toBe(300);
    expect(isExpandable(tuple)).toBe(true);
    expect(isExpandable({ kind: 'tuple', size: 0, items: [] })).toBe(false);
  });
});
