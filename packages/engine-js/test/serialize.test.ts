import { describe, expect, it } from 'vitest';

import type { ValueNode } from '@iskorka/engine-protocol';

import { MAX_PREVIEW_ITEMS, MAX_STRING_LENGTH, ValueRegistry, expandValue, serializeValue } from '../src/runtime/serialize.ts';

// Golden tests: value in, exact preview tree out. The tree is protocol, so
// any change here is a protocol change.
describe('serializeValue: primitives', () => {
  it.each([
    ['undefined', undefined, { kind: 'undefined' }],
    ['null', null, { kind: 'null' }],
    ['boolean', true, { kind: 'boolean', value: true }],
    ['number', 42, { kind: 'number', value: '42' }],
    ['negative zero', -0, { kind: 'number', value: '-0' }],
    ['NaN', Number.NaN, { kind: 'number', value: 'NaN' }],
    ['Infinity', Number.POSITIVE_INFINITY, { kind: 'number', value: 'Infinity' }],
    ['bigint', 10n ** 20n, { kind: 'bigint', value: '100000000000000000000' }],
    ['string', 'hi', { kind: 'string', value: 'hi' }],
    ['symbol', Symbol('tag'), { kind: 'symbol', description: 'tag' }],
  ])('should serialize %s', (_name, value, expected) => {
    expect(serializeValue(value)).toEqual(expected);
  });

  it('should cut a long string and keep its full length', () => {
    const node = serializeValue('a'.repeat(MAX_STRING_LENGTH + 5));
    expect(node).toEqual({ kind: 'string', value: 'a'.repeat(MAX_STRING_LENGTH), length: MAX_STRING_LENGTH + 5 });
  });
});

describe('serializeValue: objects and collections', () => {
  it('should serialize arrays and plain objects', () => {
    expect(serializeValue([1, 'a'])).toEqual({
      kind: 'array',
      length: 2,
      items: [{ kind: 'number', value: '1' }, { kind: 'string', value: 'a' }],
    });
    expect(serializeValue({ a: 1 })).toEqual({ kind: 'object', size: 1, properties: [{ key: 'a', value: { kind: 'number', value: '1' } }] });
  });

  it('should stop at the preview depth and keep the size', () => {
    expect(serializeValue({ a: { b: { c: 1 } } })).toEqual({
      kind: 'object',
      size: 1,
      properties: [{ key: 'a', value: { kind: 'object', size: 1, properties: [{ key: 'b', value: { kind: 'object', size: 1 } }] } }],
    });
  });

  it('should name class instances, array subclasses and typed arrays', () => {
    class Point {
      x = 1;
    }
    class Stack extends Array<number> {}
    expect(serializeValue(new Point())).toEqual({
      kind: 'object',
      typeName: 'Point',
      size: 1,
      properties: [{ key: 'x', value: { kind: 'number', value: '1' } }],
    });
    expect(serializeValue(Stack.from([7]))).toMatchObject({ kind: 'array', typeName: 'Stack', length: 1 });
    expect(serializeValue(new Uint8Array([1, 2]))).toEqual({
      kind: 'array',
      typeName: 'Uint8Array',
      length: 2,
      items: [{ kind: 'number', value: '1' }, { kind: 'number', value: '2' }],
    });
  });

  it('should treat a null-prototype object as a plain object', () => {
    const bare = Object.assign(Object.create(null) as object, { k: true });
    expect(serializeValue(bare)).toEqual({ kind: 'object', size: 1, properties: [{ key: 'k', value: { kind: 'boolean', value: true } }] });
  });

  it('should mark a reference back to a containing object as circular', () => {
    const node: { name: string; self?: unknown } = { name: 'node' };
    node.self = node;
    expect(serializeValue(node)).toEqual({
      kind: 'object',
      size: 2,
      properties: [
        { key: 'name', value: { kind: 'string', value: 'node' } },
        { key: 'self', value: { kind: 'circular' } },
      ],
    });
  });

  it('should serialize Map and Set entries, including object keys', () => {
    expect(serializeValue(new Map([[{ id: 1 }, 'one']]))).toEqual({
      kind: 'map',
      size: 1,
      entries: [
        {
          key: { kind: 'object', size: 1, properties: [{ key: 'id', value: { kind: 'number', value: '1' } }] },
          value: { kind: 'string', value: 'one' },
        },
      ],
    });
    expect(serializeValue(new Set(['x']))).toEqual({ kind: 'set', size: 1, items: [{ kind: 'string', value: 'x' }] });
  });

  it('should cut long collections and keep their full size', () => {
    const node = serializeValue(Array.from({ length: MAX_PREVIEW_ITEMS + 50 }, (_, index) => index));
    expect(node).toMatchObject({ kind: 'array', length: MAX_PREVIEW_ITEMS + 50 });
    expect(node.kind === 'array' ? node.items : []).toHaveLength(MAX_PREVIEW_ITEMS);
  });

  it('should show weak collections and buffers only by type', () => {
    expect(serializeValue(new WeakMap())).toEqual({ kind: 'opaque', typeName: 'WeakMap' });
    expect(serializeValue(new ArrayBuffer(4))).toEqual({ kind: 'opaque', typeName: 'ArrayBuffer' });
  });
});

describe('serializeValue: special objects', () => {
  it('should serialize an error with its cause', () => {
    const error = new Error('outer', { cause: new TypeError('inner') });
    expect(serializeValue(error)).toEqual({
      kind: 'error',
      name: 'Error',
      message: 'outer',
      stack: expect.stringContaining('outer'),
      cause: { kind: 'error', name: 'TypeError', message: 'inner', stack: expect.stringContaining('inner') },
    });
  });

  it('should describe functions, classes, async and generator functions', () => {
    function named() {}
    async function waits() {}
    function* yields() {}
    class Widget {}
    expect(serializeValue(named)).toEqual({ kind: 'function', name: 'named' });
    expect(serializeValue(waits)).toEqual({ kind: 'function', name: 'waits', isAsync: true });
    expect(serializeValue(yields)).toEqual({ kind: 'function', name: 'yields', isGenerator: true });
    expect(serializeValue(Widget)).toEqual({ kind: 'function', name: 'Widget', isClass: true });
  });

  it('should serialize dates, invalid dates, regular expressions and promises', () => {
    expect(serializeValue(new Date('2026-11-23T00:00:00.000Z'))).toEqual({ kind: 'date', iso: '2026-11-23T00:00:00.000Z' });
    expect(serializeValue(new Date(Number.NaN))).toEqual({ kind: 'date', iso: null });
    expect(serializeValue(/a+/gi)).toEqual({ kind: 'regexp', source: 'a+', flags: 'gi' });
    expect(serializeValue(Promise.resolve(1))).toEqual({ kind: 'promise' });
  });
});

describe('serializeValue: never runs user code', () => {
  it('should not call getters', () => {
    let calls = 0;
    const watched = {
      get expensive() {
        calls += 1;
        return 1;
      },
    };
    expect(serializeValue(watched)).toEqual({ kind: 'object', size: 1, properties: [{ key: 'expensive', value: { kind: 'getter' } }] });
    expect(calls).toBe(0);
  });

  it('should not trigger Proxy traps', () => {
    const trapped = new Proxy(
      {},
      {
        ownKeys() {
          throw new Error('trap called');
        },
      },
    );
    expect(serializeValue(trapped)).toEqual({ kind: 'opaque', typeName: 'Proxy' });
  });

  it('should not call an overridden Map iterator', () => {
    let calls = 0;
    class LoudMap extends Map<string, number> {
      override entries(): MapIterator<[string, number]> {
        calls += 1;
        return super.entries();
      }
    }
    expect(serializeValue(new LoudMap([['a', 1]]))).toMatchObject({ kind: 'map', typeName: 'LoudMap', size: 1 });
    expect(calls).toBe(0);
  });
});

describe('handles and expandValue', () => {
  const num = (value: number) => ({ kind: 'number', value: String(value) });
  const handleOf = (node: ValueNode): number => (node as { handle?: number }).handle as number;

  it('should give handles only to containers the preview cut and to getters', () => {
    const registry = new ValueRegistry();
    const node = serializeValue(
      {
        small: { a: 1 },
        deep: { x: { y: { z: 1 } } },
        big: Array.from({ length: MAX_PREVIEW_ITEMS + 50 }, (_, index) => index),
        get answer() {
          return 42;
        },
      },
      registry,
    );
    expect(registry.size).toBe(3);
    expect(node).not.toHaveProperty('handle');
    const [small, deep, big, answer] = (node as Extract<ValueNode, { kind: 'object' }>).properties ?? [];
    expect(small?.value).not.toHaveProperty('handle');
    const deepNode = deep?.value as Extract<ValueNode, { kind: 'object' }>;
    expect(deepNode.properties?.[0]?.value).toMatchObject({ kind: 'object', size: 1, handle: expect.any(Number) });
    expect(big?.value).toMatchObject({ kind: 'array', length: MAX_PREVIEW_ITEMS + 50, handle: expect.any(Number) });
    expect(answer?.value).toMatchObject({ kind: 'getter', handle: expect.any(Number) });
  });

  it('should page through an object of 10 000 keys from its single handle', () => {
    const registry = new ValueRegistry();
    const node = serializeValue(Object.fromEntries(Array.from({ length: 10_000 }, (_, index) => [`k${index}`, index])), registry);
    expect(registry.size).toBe(1);
    const page = expandValue(registry, handleOf(node), 100, 100);
    expect(page).toMatchObject({ kind: 'children', total: 10_000 });
    const children = page?.kind === 'children' ? page.children : [];
    expect(children).toHaveLength(100);
    expect(children[0]).toEqual({ name: 'k100', value: num(100) });
    expect(children.at(-1)).toEqual({ name: 'k199', value: num(199) });
  });

  it('should open a nested container one level further', () => {
    const registry = new ValueRegistry();
    const node = serializeValue({ deep: { x: { y: { z: 1 } } } }, registry);
    const deep = (node as Extract<ValueNode, { kind: 'object' }>).properties?.[0]?.value as Extract<ValueNode, { kind: 'object' }>;
    const x = deep.properties?.[0]?.value as ValueNode;
    expect(expandValue(registry, handleOf(x))).toEqual({
      kind: 'children',
      total: 1,
      children: [{ name: 'y', value: { kind: 'object', size: 1, properties: [{ key: 'z', value: num(1) }] } }],
    });
  });

  it('should call a getter on demand and show what it threw', () => {
    const registry = new ValueRegistry();
    const node = serializeValue(
      {
        get answer() {
          return 42;
        },
        get broken(): number {
          throw new RangeError('nope');
        },
      },
      registry,
    ) as Extract<ValueNode, { kind: 'object' }>;
    const [answer, broken] = node.properties ?? [];
    expect(expandValue(registry, handleOf(answer?.value as ValueNode))).toEqual({ kind: 'value', value: num(42) });
    expect(expandValue(registry, handleOf(broken?.value as ValueNode))).toMatchObject({ kind: 'value', threw: true, value: { kind: 'error', name: 'RangeError', message: 'nope' } });
  });

  it('should page through maps and sets', () => {
    const registry = new ValueRegistry();
    const size = MAX_PREVIEW_ITEMS + 50;
    const map = serializeValue(new Map(Array.from({ length: size }, (_, index) => [`m${index}`, index])), registry);
    const set = serializeValue(new Set(Array.from({ length: size }, (_, index) => index)), registry);
    const mapPage = expandValue(registry, handleOf(map), MAX_PREVIEW_ITEMS);
    expect(mapPage).toMatchObject({ kind: 'children', total: size });
    expect(mapPage?.kind === 'children' ? mapPage.children[0] : undefined).toEqual({ key: { kind: 'string', value: `m${MAX_PREVIEW_ITEMS}` }, value: num(MAX_PREVIEW_ITEMS) });
    const setPage = expandValue(registry, handleOf(set), MAX_PREVIEW_ITEMS);
    expect(setPage?.kind === 'children' ? setPage.children : []).toHaveLength(50);
  });

  it('should know nothing of an unknown handle', () => {
    expect(expandValue(new ValueRegistry(), 7)).toBeUndefined();
  });
});
