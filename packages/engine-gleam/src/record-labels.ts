import { readFileSync } from 'node:fs';

import type { ScriptItem } from './script-parser.ts';
import type { VendorLayout } from './vendor.ts';

// Labels of Gleam records on the BEAM: there
// a record is a tuple tagged with its variant's name in snake case, and its
// labels are gone. The runner names the fields from this table: the
// vendored packages' (labels.json, made by scripts/vendor-gleam.mjs) and the
// tab's own types, by `tag/size`.

export interface RecordLabels {
  module: string;
  variant: string;
  labels: Array<string | null>;
}

/** `tag/size` → the variants with that tag and tuple size; two of them mean the runner writes by position. */
export type LabelTable = Record<string, RecordLabels[]>;

/** The compiler's module name for every tab (compiler.ts). */
const TAB_MODULE = 'main';

/**
 * A variant's tag as the compiler makes it (compiler-core `to_snake_case`,
 * v1.18.1), the same as scripts/vendor-gleam.mjs: a capital letter, `_` and a
 * space start a word, digits do not; `HTTPError` is `h_t_t_p_error`.
 */
export function snakeCase(name: string): string {
  let out = '';
  let boundary = true;
  for (const char of name) {
    if (char === '_' || char === ' ') {
      boundary = true;
      continue;
    }
    if (char !== char.toLowerCase()) boundary = true;
    if (boundary) {
      if (out !== '') out += '_';
      boundary = false;
    }
    out += char.toLowerCase();
  }
  return out;
}

const isLabelTable = (value: unknown): value is LabelTable =>
  typeof value === 'object' && value !== null && Object.values(value).every((candidates) => Array.isArray(candidates));

/** The vendored packages' table. */
export function readVendorLabels(vendor: VendorLayout): LabelTable {
  const table: unknown = JSON.parse(readFileSync(vendor.erlangLabels, 'utf8'));
  if (!isLabelTable(table)) throw new Error(`${vendor.erlangLabels} is not a table of record labels`);
  return table;
}

/** Two tables as one; a `tag/size` both have lists the variants of both. */
export function mergeLabels(first: LabelTable, second: LabelTable): LabelTable {
  const merged: LabelTable = { ...first };
  for (const [key, variants] of Object.entries(second)) merged[key] = [...(merged[key] ?? []), ...variants];
  return merged;
}

/** `table` with the custom types of a module's items added. */
export function withModuleLabels(table: LabelTable, module: string, items: readonly ScriptItem[]): LabelTable {
  const added: LabelTable = { ...table };
  for (const item of items) {
    for (const { name, labels } of item.variants ?? []) {
      const key = `${snakeCase(name)}/${labels.length + 1}`;
      added[key] = [...(added[key] ?? []), { module, variant: name, labels }];
    }
  }
  return added;
}

/** The vendored table with the tab's own custom types added. */
export const withTabLabels = (vendor: LabelTable, items: readonly ScriptItem[]): LabelTable => withModuleLabels(vendor, TAB_MODULE, items);
