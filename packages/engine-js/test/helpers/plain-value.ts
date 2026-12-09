import type { ValueNode } from '@iskorka/engine-protocol';

// Turns a preview tree back into a plain JS value, so tests about probe
// semantics compare values, not the serialization format (which has its own
// golden tests). Kinds without a plain equivalent keep a small tagged object.
export function toPlain(node: ValueNode | undefined): unknown {
  if (node === undefined) return undefined;
  switch (node.kind) {
    case 'null':
      return null;
    case 'boolean':
    case 'string':
      return node.value;
    case 'number':
      return Number(node.value);
    case 'bigint':
      return BigInt(node.value);
    case 'function':
      return { kind: 'function', name: node.name };
    case 'array':
      return node.items ? node.items.map(toPlain) : node;
    case 'object':
      return node.properties ? Object.fromEntries(node.properties.map(({ key, value }) => [key, toPlain(value)])) : node;
    case 'map':
      return node.entries ? new Map(node.entries.map(({ key, value }) => [toPlain(key), toPlain(value)])) : node;
    case 'set':
      return node.items ? new Set(node.items.map(toPlain)) : node;
    case 'date':
      return node.iso === null ? new Date(Number.NaN) : new Date(node.iso);
    default:
      return node;
  }
}
