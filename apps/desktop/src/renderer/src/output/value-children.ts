import type { Entry, ValueChild, ValueNode } from '@iskorka/engine-protocol';

import { atomKey, formatValue } from './format-value.ts';
import type { Notation } from './format-value.ts';

/** Children the preview already holds, in the order value/expand pages through them. */
export function previewChildren(node: ValueNode): ValueChild[] {
  switch (node.kind) {
    case 'object':
      return node.properties?.map(({ key, value }) => ({ name: key, value })) ?? [];
    case 'array':
    case 'tuple':
    case 'bytes':
      return node.items?.map((value, index) => ({ name: String(index), value })) ?? [];
    case 'map':
      return node.entries?.map(({ key, value }) => ({ key, value })) ?? [];
    case 'set':
      return node.items?.map((value) => ({ value })) ?? [];
    case 'error':
      return node.cause ? [{ name: 'cause', value: node.cause }] : [];
    default:
      return [];
  }
}

/** How many children the value has in all; the preview may hold fewer. */
export function childCount(node: ValueNode): number {
  switch (node.kind) {
    case 'object':
    case 'map':
    case 'set':
      return node.size;
    case 'array':
      return node.length;
    case 'tuple':
      return node.size;
    case 'bytes':
      return node.byteLength;
    case 'node':
      return node.childCount;
    default:
      return previewChildren(node).length;
  }
}

export function handleOf(node: ValueNode): number | undefined {
  return 'handle' in node ? node.handle : undefined;
}

/** A container with children to show; a getter is opened by its own button instead. */
export function isExpandable(node: ValueNode): boolean {
  return node.kind !== 'getter' && childCount(node) > 0 && (previewChildren(node).length > 0 || handleOf(node) !== undefined);
}

/** The values an entry shows: console arguments, then the probed or inspected value. */
export function entryValues(entry: Entry): ValueNode[] {
  return [...(entry.args ?? []), ...(entry.value ? [entry.value] : [])];
}

export function isExpandableEntry(entry: Entry): boolean {
  return entryValues(entry).some(isExpandable);
}

/** What precedes a child's value in the tree: `name: `, `key => ` or nothing for a set item. */
export function childPrefix(child: ValueChild, notation: Notation = 'js'): string {
  if (child.name !== undefined) return `${child.name}: `;
  // Elixir writes an atom key the way it is typed in a map: `a: 1`.
  if (child.key && notation === 'elixir' && child.key.kind === 'atom' && child.key.text.startsWith(':')) return `${atomKey(child.key.text)} `;
  if (child.key) return `${formatValue(child.key, notation)} => `;
  return '';
}
