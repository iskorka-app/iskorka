import path from 'node:path';
import { pathToFileURL } from 'node:url';

import type { ValueChild, ValueExpansion, ValueNode } from '@iskorka/engine-protocol';
import { MAX_EXPAND_LIMIT, MAX_PREVIEW_ITEMS, MAX_STRING_LENGTH, PREVIEW_DEPTH, expandValue, serializeValue } from '@iskorka/engine-js/serialize';
import type { ValueRegistry } from '@iskorka/engine-js/serialize';

// Values of a Gleam run on the JavaScript target as Gleam knows them: a list
// is a List, not a chain of {head, tail}; a record is its variant with labels
// or positions; a tuple is a JS array; Nil is undefined. Classes are told by
// `instanceof` on the ones the tab's own module loaded, never by name: a
// variant may be called Map or Error. Anything else, a JS value from FFI,
// goes to the JS serializer and keeps its handles.
//
// Numbers stay as JavaScript has them: on this target `1.0` is `1`, and Gleam
// prints it so too.

type GleamClass = abstract new (...args: never[]) => object;

/** The classes the tab's module shares: the stdlib's own, loaded from the same files. */
export interface GleamClasses {
  CustomType: GleamClass;
  List: GleamClass;
  BitArray: GleamClass;
  UtfCodepoint: GleamClass;
  Dict: GleamClass;
  Set: GleamClass;
  /** dict.mjs's fold: the only way through a Dict's trie. */
  foldDict: (dict: object, state: unknown, fold: (state: unknown, key: unknown, value: unknown) => unknown) => unknown;
}

const isClass = (value: unknown): value is GleamClass => typeof value === 'function';

interface PreludeModule {
  CustomType: GleamClass;
  List: GleamClass;
  BitArray: GleamClass;
  UtfCodepoint: GleamClass;
}

/** Loads the classes from the files the tab's module imports, so `instanceof` holds for its values. */
export async function loadGleamClasses(libraryDirectory: string): Promise<GleamClasses> {
  const url = (file: string): string => pathToFileURL(path.join(libraryDirectory, file)).href;
  const prelude: PreludeModule = await import(url('gleam.mjs'));
  const dict: { default: GleamClass; fold: GleamClasses['foldDict'] } = await import(url('dict.mjs'));
  // gleam/set.mjs keeps its class to itself; an empty set shows it.
  const set: { new$: () => object } = await import(url('gleam/set.mjs'));
  const SetClass: unknown = set.new$().constructor;
  if (!isClass(SetClass)) throw new Error('gleam/set made no set');
  return {
    CustomType: prelude.CustomType,
    List: prelude.List,
    BitArray: prelude.BitArray,
    UtfCodepoint: prelude.UtfCodepoint,
    Dict: dict.default,
    Set: SetClass,
    foldDict: dict.fold,
  };
}

/** Handles of Gleam containers start here; lower ones are the JS serializer's. */
export const GLEAM_HANDLE_BASE = 1_000_000_000;

/** fold has no way out; this stops it once a preview has its items. */
const ENOUGH = Symbol('enough');

/** What a Gleam value holds, for its preview and its expansion. */
type Container =
  | { kind: 'list'; items: (limit: number, offset: number) => unknown[]; total: () => number }
  | { kind: 'tuple'; items: unknown[] }
  | { kind: 'record'; keys: string[]; object: object }
  | { kind: 'dict'; dict: object; size: number }
  | { kind: 'set'; dict: object; size: number }
  | { kind: 'bytes'; bytes: number[] };

const functionRepr = (fn: Function): string => `//fn(${Array.from({ length: fn.length }, (_, index) => String.fromCharCode(97 + (index % 26))).join(', ')}) { ... }`;

export class GleamValues {
  private readonly classes: GleamClasses;
  private readonly jsRegistry: ValueRegistry;
  private readonly targets = new Map<number, Container>();
  private nextHandle = GLEAM_HANDLE_BASE;

  constructor(classes: GleamClasses, jsRegistry: ValueRegistry) {
    this.classes = classes;
    this.jsRegistry = jsRegistry;
  }

  /** Handles held, of both serializers: a run keeps its worker for `value/expand` while there are any. */
  get size(): number {
    return this.targets.size + this.jsRegistry.size;
  }

  serialize(value: unknown): ValueNode {
    return this.at(value, 0);
  }

  expand(handle: number, offset = 0, limit = MAX_PREVIEW_ITEMS): ValueExpansion | undefined {
    if (handle < GLEAM_HANDLE_BASE) return expandValue(this.jsRegistry, handle, offset, limit);
    const container = this.targets.get(handle);
    if (!container) return undefined;
    const start = Math.max(0, Math.trunc(offset));
    const count = Math.min(Math.max(1, Math.trunc(limit)), MAX_EXPAND_LIMIT);
    const child = (value: unknown): ValueNode => this.at(value, 1);
    const named = (values: unknown[], first: number): ValueChild[] => values.map((value, index) => ({ name: String(first + index), value: child(value) }));
    switch (container.kind) {
      case 'list':
        return { kind: 'children', total: container.total(), children: named(container.items(count, start), start) };
      case 'tuple':
        return { kind: 'children', total: container.items.length, children: named(container.items.slice(start, start + count), start) };
      case 'bytes':
        return { kind: 'children', total: container.bytes.length, children: named(container.bytes.slice(start, start + count), start) };
      case 'record':
        return {
          kind: 'children',
          total: container.keys.length,
          children: container.keys.slice(start, start + count).map((key) => ({ name: key, value: child(Reflect.get(container.object, key)) })),
        };
      case 'dict':
        return { kind: 'children', total: container.size, children: this.dictEntries(container.dict, start, count).map(([key, value]) => ({ key: child(key), value: child(value) })) };
      case 'set':
        return { kind: 'children', total: container.size, children: this.dictEntries(container.dict, start, count).map(([key]) => ({ value: child(key) })) };
    }
  }

  private dictEntries(dict: object, offset: number, count: number): Array<[unknown, unknown]> {
    const entries: Array<[unknown, unknown]> = [];
    let index = 0;
    try {
      this.classes.foldDict(dict, undefined, (state, key, value) => {
        if (index >= offset) entries.push([key, value]);
        index += 1;
        if (entries.length >= count) throw ENOUGH;
        return state;
      });
    } catch (stop) {
      if (stop !== ENOUGH) throw stop;
    }
    return entries;
  }

  /** A handle when the preview leaves something out; none when it shows it all. */
  private handle(container: Container, shown: number | undefined, total: number): { handle?: number } {
    if (total === 0 || (shown !== undefined && shown >= total)) return {};
    const handle = this.nextHandle;
    this.nextHandle += 1;
    this.targets.set(handle, container);
    return { handle };
  }

  private at(value: unknown, depth: number): ValueNode {
    switch (typeof value) {
      case 'undefined':
        return { kind: 'undefined' };
      case 'boolean':
        return { kind: 'boolean', value };
      case 'number':
        return { kind: 'number', value: Object.is(value, -0) ? '-0' : String(value) };
      case 'string':
        return value.length > MAX_STRING_LENGTH ? { kind: 'string', value: value.slice(0, MAX_STRING_LENGTH), length: value.length } : { kind: 'string', value };
      case 'function':
        return { kind: 'object', typeName: 'fn', size: 0, repr: functionRepr(value) };
      case 'object':
        if (value === null) return { kind: 'null' };
        return this.gleamObject(value, depth) ?? serializeValue(value, this.jsRegistry);
      default:
        return serializeValue(value, this.jsRegistry);
    }
  }

  /** Previews of `items` one level down, while the preview is shallow enough. */
  private previews(items: unknown[], depth: number): ValueNode[] | undefined {
    return depth < PREVIEW_DEPTH ? items.map((item) => this.at(item, depth + 1)) : undefined;
  }

  private gleamObject(object: object, depth: number): ValueNode | undefined {
    const { classes } = this;
    if (object instanceof classes.List) return this.list(object, depth);
    if (Array.isArray(object)) {
      const container: Container = { kind: 'tuple', items: [...object] };
      const items = this.previews(container.items.slice(0, MAX_PREVIEW_ITEMS), depth);
      return { kind: 'tuple', size: container.items.length, ...(items ? { items } : {}), ...this.handle(container, items?.length, container.items.length) };
    }
    if (object instanceof classes.Dict) {
      const size = Number(Reflect.get(object, 'size'));
      const container: Container = { kind: 'dict', dict: object, size };
      const entries = depth < PREVIEW_DEPTH ? this.dictEntries(object, 0, MAX_PREVIEW_ITEMS).map(([key, value]) => ({ key: this.at(key, depth + 1), value: this.at(value, depth + 1) })) : undefined;
      return { kind: 'map', typeName: 'Dict', size, ...(entries ? { entries } : {}), ...this.handle(container, entries?.length, size) };
    }
    if (object instanceof classes.Set) {
      const dict: unknown = Reflect.get(object, 'dict');
      if (!(typeof dict === 'object' && dict !== null && dict instanceof classes.Dict)) return undefined;
      const size = Number(Reflect.get(dict, 'size'));
      const container: Container = { kind: 'set', dict, size };
      const items = depth < PREVIEW_DEPTH ? this.dictEntries(dict, 0, MAX_PREVIEW_ITEMS).map(([key]) => this.at(key, depth + 1)) : undefined;
      return { kind: 'set', typeName: 'Set', size, ...(items ? { items } : {}), ...this.handle(container, items?.length, size) };
    }
    if (object instanceof classes.BitArray) return this.bitArray(object, depth);
    if (object instanceof classes.UtfCodepoint) {
      const code = Number(Reflect.get(object, 'value'));
      return { kind: 'object', typeName: 'UtfCodepoint', size: 0, repr: `//utfcodepoint(${String.fromCodePoint(code)})` };
    }
    if (object instanceof classes.CustomType) {
      const keys = Object.keys(object);
      const container: Container = { kind: 'record', keys, object };
      const typeName = object.constructor.name;
      const properties = depth < PREVIEW_DEPTH ? keys.slice(0, MAX_PREVIEW_ITEMS).map((key) => ({ key, value: this.at(Reflect.get(object, key), depth + 1) })) : undefined;
      return { kind: 'object', typeName, size: keys.length, ...(properties ? { properties } : {}), ...this.handle(container, properties?.length, keys.length) };
    }
    return undefined;
  }

  private list(list: object, depth: number): ValueNode {
    const { List } = this.classes;
    // A List is `head` and `tail` down to an Empty: walked, never copied whole.
    const walk = function* (from: object): Generator<unknown> {
      let node: unknown = from;
      while (node instanceof List && 'head' in node && 'tail' in node) {
        yield node.head;
        node = node.tail;
      }
    };
    const items = (limit: number, offset: number): unknown[] => {
      const out: unknown[] = [];
      let index = 0;
      for (const item of walk(list)) {
        if (index >= offset + limit) break;
        if (index >= offset) out.push(item);
        index += 1;
      }
      return out;
    };
    let counted: number | undefined;
    const total = (): number => {
      if (counted === undefined) {
        counted = 0;
        const items = walk(list);
        while (!items.next().done) counted += 1;
      }
      return counted;
    };
    const container: Container = { kind: 'list', items, total };
    const previewed = this.previews(items(MAX_PREVIEW_ITEMS, 0), depth);
    return { kind: 'array', length: total(), ...(previewed ? { items: previewed } : {}), ...this.handle(container, previewed?.length, total()) };
  }

  private bitArray(bits: object, depth: number): ValueNode {
    const bitSize = Number(Reflect.get(bits, 'bitSize'));
    const byteAt = Reflect.get(bits, 'byteAt');
    const wholeBytes = Math.floor(bitSize / 8);
    const byte = (index: number): number => Number(typeof byteAt === 'function' ? Reflect.apply(byteAt, bits, [index]) : 0);
    const bytes = Array.from({ length: wholeBytes }, (_, index) => byte(index));
    const restBits = bitSize % 8;
    // A last byte that is not whole has no ValueNode of its own: Gleam's text says it.
    if (restBits > 0) {
      const last = byte(wholeBytes) >> (8 - restBits);
      return { kind: 'object', typeName: 'BitArray', size: 0, repr: `<<${[...bytes.map(String), `${last}:size(${restBits})`].join(', ')}>>` };
    }
    const container: Container = { kind: 'bytes', bytes };
    const items = this.previews(bytes.slice(0, MAX_PREVIEW_ITEMS), depth);
    return { kind: 'bytes', byteLength: bytes.length, ...(items ? { items } : {}), ...this.handle(container, items?.length, bytes.length) };
  }
}
