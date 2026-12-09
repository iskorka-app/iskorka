import { types } from 'node:util';

import type { ValueChild, ValueExpansion, ValueNode } from '@iskorka/engine-protocol';

/** Containers at this depth or deeper come without children (root is depth 0). */
export const PREVIEW_DEPTH = 2;
/** At most this many items, entries or properties per container, and per expand page by default. */
export const MAX_PREVIEW_ITEMS = 100;
export const MAX_STRING_LENGTH = 10_000;
export const MAX_EXPAND_LIMIT = 1000;

type ObjectNode = Extract<ValueNode, { kind: 'object' }>;
type DomNodeValue = Extract<ValueNode, { kind: 'node' }>;

/** An element's own text is shown in its preview up to this length; longer text is a child to open. */
const INLINE_TEXT_LENGTH = 100;
const MAX_ATTRIBUTES = 20;
const MAX_ATTRIBUTE_LENGTH = 200;
const ELEMENT_NODE = 1;
const TEXT_NODE = 3;
const CDATA_SECTION_NODE = 4;
const COMMENT_NODE = 8;
const DOCUMENT_TYPE_NODE = 10;

type HandleTarget = { kind: 'container'; object: object } | { kind: 'getter'; object: object; get: () => unknown };

/**
 * What the handles of one run's previews point at (protocol 0.2). It holds
 * the objects alive, so it lives exactly as long as the run's values are kept.
 */
export class ValueRegistry {
  private readonly targets = new Map<number, HandleTarget>();
  private nextHandle = 1;

  register(target: HandleTarget): number {
    const handle = this.nextHandle;
    this.nextHandle += 1;
    this.targets.set(handle, target);
    return handle;
  }

  get(handle: number): HandleTarget | undefined {
    return this.targets.get(handle);
  }

  get size(): number {
    return this.targets.size;
  }
}

interface Walk {
  depth: number;
  /** Objects on the path from the root, to spot cycles. */
  ancestors: readonly object[];
  /** Set when the preview hands out handles. */
  registry?: ValueRegistry;
}

/** A handle for a container the preview cut (by depth or by item count); none for one shown in full. */
function containerHandle(object: object, walk: Walk, shown: number | undefined, total: number): { handle?: number } {
  if (!walk.registry || (shown !== undefined && shown >= total)) return {};
  return { handle: walk.registry.register({ kind: 'container', object }) };
}

// Everything is read through descriptors and built-in prototype methods, so
// taking a preview never runs user code: no getters, no Proxy traps, no
// overridden iterators.

// Objects of one class share a prototype; a preview of 10k objects would
// otherwise repeat the same two descriptor lookups 10k times.
const constructorNames = new WeakMap<object, string | undefined>();

function constructorName(object: object): string | undefined {
  const prototype: object | null = Object.getPrototypeOf(object);
  if (prototype === null) return undefined;
  if (constructorNames.has(prototype)) return constructorNames.get(prototype);
  const constructor: unknown = Object.getOwnPropertyDescriptor(prototype, 'constructor')?.value;
  const name: unknown = typeof constructor === 'function' ? Object.getOwnPropertyDescriptor(constructor, 'name')?.value : undefined;
  const result = typeof name === 'string' && name.length > 0 ? name : undefined;
  constructorNames.set(prototype, result);
  return result;
}

/** Class name, unless it is the built-in one the kind already implies. */
function typeNameUnless(object: object, builtIn: string): string | undefined {
  const name = constructorName(object);
  return name === builtIn ? undefined : name;
}

function ownDataValue(object: object, key: PropertyKey): unknown {
  return Object.getOwnPropertyDescriptor(object, key)?.value;
}

/** Calls a built-in accessor from a prototype (Map#size, RegExp#flags) on the object, bypassing overrides. */
function builtInGetter(prototype: object, key: string, object: object): unknown {
  const getter = Object.getOwnPropertyDescriptor(prototype, key)?.get;
  return getter ? Reflect.apply(getter, object, []) : undefined;
}

function serializeString(value: string): ValueNode {
  return value.length > MAX_STRING_LENGTH
    ? { kind: 'string', value: value.slice(0, MAX_STRING_LENGTH), length: value.length }
    : { kind: 'string', value };
}

function serializeFunction(value: Function): ValueNode {
  const name = ownDataValue(value, 'name');
  const node: ValueNode = { kind: 'function', name: typeof name === 'string' ? name : '' };
  if (Function.prototype.toString.call(value).startsWith('class')) node.isClass = true;
  if (types.isAsyncFunction(value)) node.isAsync = true;
  if (types.isGeneratorFunction(value)) node.isGenerator = true;
  return node;
}

function child(value: unknown, walk: Walk, parent: object): ValueNode {
  return serializeAt(value, { depth: walk.depth + 1, ancestors: [...walk.ancestors, parent], registry: walk.registry });
}

function propertyValue(object: object, key: string, walk: Walk): ValueNode {
  const descriptor = Object.getOwnPropertyDescriptor(object, key);
  if (!descriptor) return { kind: 'undefined' };
  const { get } = descriptor;
  if (get && walk.registry) return { kind: 'getter', handle: walk.registry.register({ kind: 'getter', object, get }) };
  if (get || descriptor.set) return { kind: 'getter' };
  return child(descriptor.value, walk, object);
}

// V8 keeps `stack` as an own accessor on errors. Reading it is what
// console.log does too; it only runs user code if the tab replaced
// Error.prepareStackTrace.
function errorStack(error: Error): unknown {
  const descriptor = Object.getOwnPropertyDescriptor(error, 'stack');
  if (!descriptor) return undefined;
  if (!descriptor.get) return descriptor.value;
  try {
    return types.isNativeError(error) ? Reflect.apply(descriptor.get, error, []) : undefined;
  } catch {
    return undefined;
  }
}

type ErrorTextRestorer = (message: string, stack: string | undefined) => string;

let restoreErrorText: ErrorTextRestorer = (message) => message;

/** Set by the run worker once the tab code is instrumented (runtime/tab-text.ts). */
export function setErrorTextRestorer(restore: ErrorTextRestorer): void {
  restoreErrorText = restore;
}

function serializeError(error: Error, walk: Walk): ValueNode {
  const name = ownDataValue(error, 'name') ?? constructorName(error) ?? 'Error';
  const rawMessage = ownDataValue(error, 'message');
  const rawStack = errorStack(error);
  const stack = typeof rawStack === 'string' ? rawStack : undefined;
  const message = typeof rawMessage === 'string' ? restoreErrorText(rawMessage, stack) : '';
  const node: ValueNode = { kind: 'error', name: String(name), message };
  if (stack !== undefined) node.stack = typeof rawMessage === 'string' ? stack.replace(rawMessage, message) : stack;
  if (Object.hasOwn(error, 'cause')) node.cause = propertyValue(error, 'cause', walk);
  return node;
}

function arrayLikeLength(object: object): number {
  return types.isTypedArray(object)
    ? Number(builtInGetter(Object.getPrototypeOf(Uint8Array.prototype) as object, 'length', object))
    : Number(ownDataValue(object, 'length'));
}

function serializeArrayLike(object: ArrayLike<unknown> & object, walk: Walk, typeName: string | undefined): ValueNode {
  const length = arrayLikeLength(object);
  const node: ValueNode = { kind: 'array', length, ...(typeName ? { typeName } : {}) };
  if (walk.depth < PREVIEW_DEPTH) {
    const count = Math.min(length, MAX_PREVIEW_ITEMS);
    node.items = Array.from({ length: count }, (_, index) => propertyValue(object, String(index), walk));
  }
  return { ...node, ...containerHandle(object, walk, node.items?.length, length) };
}

function serializeMap(map: Map<unknown, unknown>, walk: Walk): ValueNode {
  const node: ValueNode = { kind: 'map', size: Number(builtInGetter(Map.prototype, 'size', map)) };
  const typeName = typeNameUnless(map, 'Map');
  if (typeName) node.typeName = typeName;
  if (walk.depth < PREVIEW_DEPTH) {
    node.entries = [];
    for (const [key, value] of Map.prototype.entries.call(map)) {
      if (node.entries.length >= MAX_PREVIEW_ITEMS) break;
      node.entries.push({ key: child(key, walk, map), value: child(value, walk, map) });
    }
  }
  return { ...node, ...containerHandle(map, walk, node.entries?.length, node.size) };
}

function serializeSet(set: Set<unknown>, walk: Walk): ValueNode {
  const node: ValueNode = { kind: 'set', size: Number(builtInGetter(Set.prototype, 'size', set)) };
  const typeName = typeNameUnless(set, 'Set');
  if (typeName) node.typeName = typeName;
  if (walk.depth < PREVIEW_DEPTH) {
    node.items = [];
    for (const item of Set.prototype.values.call(set)) {
      if (node.items.length >= MAX_PREVIEW_ITEMS) break;
      node.items.push(child(item, walk, set));
    }
  }
  return { ...node, ...containerHandle(set, walk, node.items?.length, node.size) };
}

function serializeObject(object: object, walk: Walk): ValueNode {
  const keys = Object.keys(object);
  const node: ObjectNode = { kind: 'object', size: keys.length };
  const typeName = typeNameUnless(object, 'Object');
  if (typeName) node.typeName = typeName;
  if (walk.depth < PREVIEW_DEPTH) {
    node.properties = keys.slice(0, MAX_PREVIEW_ITEMS).map((key) => ({ key, value: propertyValue(object, key, walk) }));
  }
  return { ...node, ...containerHandle(object, walk, node.properties?.length, keys.length) };
}

// DOM nodes (protocol 0.3, environments with a page). The DOM's accessors
// live on its prototypes (Node, Element, CharacterData, …); reading them from
// there skips anything the tab code set on the node itself.

function platformGetter(object: object, key: string): unknown {
  for (let prototype: object | null = Object.getPrototypeOf(object); prototype !== null; prototype = Object.getPrototypeOf(prototype)) {
    const get = Object.getOwnPropertyDescriptor(prototype, key)?.get;
    if (get) return Reflect.apply(get, object, []);
  }
  return undefined;
}

/** Whether a global DOM interface (Node, NodeList, …) is on the object's prototype chain; never true outside a page. */
function isPlatformInstance(object: object, interfaceName: string): boolean {
  // A data property of the global in a page, so reading it calls nothing.
  const platform: unknown = Object.getOwnPropertyDescriptor(globalThis, interfaceName)?.value;
  if (typeof platform !== 'function') return false;
  const prototype: unknown = Object.getOwnPropertyDescriptor(platform, 'prototype')?.value;
  return typeof prototype === 'object' && prototype !== null && Object.prototype.isPrototypeOf.call(prototype, object);
}

/** The nodes of a NodeList, an HTMLCollection or a NamedNodeMap, read with their own `length` and `item`. */
function listItems(list: object): object[] {
  const length = Number(platformGetter(list, 'length'));
  let item: unknown;
  for (let prototype: object | null = Object.getPrototypeOf(list); prototype !== null && typeof item !== 'function'; prototype = Object.getPrototypeOf(prototype)) {
    item = Object.getOwnPropertyDescriptor(prototype, 'item')?.value;
  }
  if (typeof item !== 'function' || !Number.isInteger(length)) return [];
  return Array.from({ length }, (_, index) => Reflect.apply(item as (index: number) => unknown, list, [index])).filter(
    (node): node is object => typeof node === 'object' && node !== null,
  );
}

const isDomList = (object: object): boolean => isPlatformInstance(object, 'NodeList') || isPlatformInstance(object, 'HTMLCollection');

function nodeData(node: object): string {
  return String(platformGetter(node, 'data') ?? '');
}

/** Children worth showing: text that is only whitespace (indentation) is left out, as DevTools does. */
function significantChildren(node: object): object[] {
  const children = platformGetter(node, 'childNodes');
  if (typeof children !== 'object' || children === null) return [];
  return listItems(children).filter((child) => Number(platformGetter(child, 'nodeType')) !== TEXT_NODE || nodeData(child).trim() !== '');
}

const truncate = (text: string, length: number): string => (text.length > length ? `${text.slice(0, length)}…` : text);

function nodeName(node: object, nodeType: number): string {
  if (nodeType === ELEMENT_NODE) return String(platformGetter(node, 'localName'));
  if (nodeType === DOCUMENT_TYPE_NODE) return String(platformGetter(node, 'name'));
  return String(platformGetter(node, 'nodeName')).toLowerCase();
}

function serializeDomNode(node: object, walk: Walk): ValueNode {
  const nodeType = Number(platformGetter(node, 'nodeType'));
  const value: DomNodeValue = { kind: 'node', nodeType, name: nodeName(node, nodeType), childCount: 0 };
  if (nodeType === TEXT_NODE || nodeType === CDATA_SECTION_NODE || nodeType === COMMENT_NODE) {
    value.text = truncate(nodeData(node), MAX_STRING_LENGTH);
    return value;
  }
  if (nodeType === ELEMENT_NODE) {
    const attributes = platformGetter(node, 'attributes');
    const shown = typeof attributes === 'object' && attributes !== null ? listItems(attributes).slice(0, MAX_ATTRIBUTES) : [];
    if (shown.length > 0) {
      value.attributes = shown.map((attribute) => ({
        name: String(platformGetter(attribute, 'name')),
        value: truncate(String(platformGetter(attribute, 'value') ?? ''), MAX_ATTRIBUTE_LENGTH),
      }));
    }
  }
  const children = significantChildren(node);
  value.childCount = children.length;
  const [only] = children;
  if (nodeType === ELEMENT_NODE && children.length === 1 && only && Number(platformGetter(only, 'nodeType')) === TEXT_NODE && nodeData(only).length <= INLINE_TEXT_LENGTH) {
    value.text = nodeData(only);
    return value;
  }
  return { ...value, ...(children.length > 0 ? containerHandle(node, walk, 0, children.length) : {}) };
}

function serializeDomList(list: object, walk: Walk): ValueNode {
  const items = listItems(list);
  const node: ValueNode = { kind: 'array', typeName: constructorName(list) ?? 'NodeList', length: items.length };
  if (walk.depth < PREVIEW_DEPTH) node.items = items.slice(0, MAX_PREVIEW_ITEMS).map((item) => child(item, walk, list));
  return { ...node, ...containerHandle(list, walk, node.items?.length, items.length) };
}

function serializeObjectLike(object: object, walk: Walk): ValueNode {
  if (isPlatformInstance(object, 'Node')) return serializeDomNode(object, walk);
  if (isDomList(object)) return serializeDomList(object, walk);
  if (walk.ancestors.includes(object)) {
    const typeName = typeNameUnless(object, 'Object');
    return { kind: 'circular', ...(typeName ? { typeName } : {}) };
  }
  if (types.isProxy(object)) return { kind: 'opaque', typeName: 'Proxy' };
  if (types.isPromise(object)) return { kind: 'promise' };
  if (types.isDate(object)) {
    const time = Date.prototype.getTime.call(object);
    return { kind: 'date', iso: Number.isNaN(time) ? null : Date.prototype.toISOString.call(object) };
  }
  if (types.isRegExp(object)) {
    return {
      kind: 'regexp',
      source: String(builtInGetter(RegExp.prototype, 'source', object)),
      flags: String(builtInGetter(RegExp.prototype, 'flags', object)),
    };
  }
  if (types.isNativeError(object) || object instanceof Error) return serializeError(object as Error, walk);
  if (types.isMap(object)) return serializeMap(object as Map<unknown, unknown>, walk);
  if (types.isSet(object)) return serializeSet(object as Set<unknown>, walk);
  if (types.isTypedArray(object)) return serializeArrayLike(object as unknown as ArrayLike<unknown> & object, walk, constructorName(object));
  if (Array.isArray(object)) return serializeArrayLike(object, walk, typeNameUnless(object, 'Array'));
  if (types.isWeakMap(object) || types.isWeakSet(object) || types.isAnyArrayBuffer(object) || types.isDataView(object)) {
    return { kind: 'opaque', typeName: constructorName(object) ?? 'Object' };
  }
  return serializeObject(object, walk);
}

function serializeAt(value: unknown, walk: Walk): ValueNode {
  switch (typeof value) {
    case 'undefined':
      return { kind: 'undefined' };
    case 'boolean':
      return { kind: 'boolean', value };
    case 'number':
      return { kind: 'number', value: Object.is(value, -0) ? '-0' : String(value) };
    case 'bigint':
      return { kind: 'bigint', value: value.toString() };
    case 'string':
      return serializeString(value);
    case 'symbol':
      return { kind: 'symbol', description: value.description ?? '' };
    case 'function':
      return serializeFunction(value);
    default:
      if (value === null) return { kind: 'null' };
      try {
        return serializeObjectLike(value as object, walk);
      } catch {
        // Exotic host objects can still throw on descriptor access; show the type at least.
        return { kind: 'opaque', typeName: 'unknown' };
      }
  }
}

/** Preview of a value for an entry; never runs user code. With a registry, cut containers and getters get handles. */
export function serializeValue(value: unknown, registry?: ValueRegistry): ValueNode {
  return serializeAt(value, { depth: 0, ancestors: [], ...(registry ? { registry } : {}) });
}

/** Up to `count` items of an iterator after skipping `offset`, without building the whole list. */
function page<T>(iterator: Iterable<T>, offset: number, count: number): T[] {
  const items: T[] = [];
  let index = 0;
  for (const item of iterator) {
    if (index >= offset + count) break;
    if (index >= offset) items.push(item);
    index += 1;
  }
  return items;
}

function containerChildren(object: object, offset: number, count: number, walk: Walk): { total: number; children: ValueChild[] } {
  if (isPlatformInstance(object, 'Node')) {
    const children = significantChildren(object);
    return { total: children.length, children: children.slice(offset, offset + count).map((node) => ({ value: child(node, walk, object) })) };
  }
  if (isDomList(object)) {
    const items = listItems(object);
    return { total: items.length, children: items.slice(offset, offset + count).map((item, index) => ({ name: String(offset + index), value: child(item, walk, object) })) };
  }
  if (types.isMap(object)) {
    const map = object as Map<unknown, unknown>;
    const entries = page(Map.prototype.entries.call(map), offset, count);
    return { total: Number(builtInGetter(Map.prototype, 'size', map)), children: entries.map(([key, value]) => ({ key: child(key, walk, map), value: child(value, walk, map) })) };
  }
  if (types.isSet(object)) {
    const set = object as Set<unknown>;
    return { total: Number(builtInGetter(Set.prototype, 'size', set)), children: page(Set.prototype.values.call(set), offset, count).map((item) => ({ value: child(item, walk, set) })) };
  }
  const keys = types.isTypedArray(object) || Array.isArray(object)
    ? Array.from({ length: arrayLikeLength(object) }, (_, index) => String(index))
    : Object.keys(object);
  return { total: keys.length, children: keys.slice(offset, offset + count).map((name) => ({ name, value: propertyValue(object, name, walk) })) };
}

/**
 * Opens a handle (protocol `value/expand`): a page of a container's children,
 * each previewed one level below a root entry, or what a getter returns. The
 * getter is the one place where user code runs on the user's request.
 * Undefined for an unknown handle.
 */
export function expandValue(registry: ValueRegistry, handle: number, offset = 0, limit = MAX_PREVIEW_ITEMS): ValueExpansion | undefined {
  const target = registry.get(handle);
  if (!target) return undefined;
  const root: Walk = { depth: 0, ancestors: [], registry };
  if (target.kind === 'getter') {
    try {
      return { kind: 'value', value: serializeAt(Reflect.apply(target.get, target.object, []), root) };
    } catch (error) {
      return { kind: 'value', value: serializeAt(error, root), threw: true };
    }
  }
  const count = Math.min(Math.max(1, Math.trunc(limit)), MAX_EXPAND_LIMIT);
  return { kind: 'children', ...containerChildren(target.object, Math.max(0, Math.trunc(offset)), count, root) };
}
