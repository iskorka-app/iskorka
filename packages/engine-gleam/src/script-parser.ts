import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { vendorPaths } from './vendor.ts';
import type { VendorLayout } from './vendor.ts';

// The top-level items of a Gleam script, from the glance fork's `script`
// (glance-fork/README.md): what a module may hold plus statements, in source
// order, and the statements nested in them.
// Spans count UTF-16 code units, as the editor does.

export type StatementKind = 'let' | 'let-assert' | 'use' | 'assert' | 'expression';
export type ScriptItemKind = 'import' | 'custom-type' | 'type-alias' | 'constant' | 'function' | StatementKind;

/** UTF-16 offsets into the source: `start` inclusive, `end` exclusive. */
export interface Span {
  start: number;
  end: number;
}

export interface ScriptItem extends Span {
  kind: ScriptItemKind;
  /** A function's name, and whether it is `pub`. */
  name?: string;
  isPublic?: boolean;
  /** What a probe can wrap: a let's value, an expression statement itself. A `use` or `assert` has none. */
  value?: Span;
  /** A let's pattern: what it binds. */
  pattern?: Span;
  /** An expression statement that prints: a gleam/io print call, piped into or not, or `echo`. */
  prints?: boolean;
  /** A custom type's variants: each one's name and its fields' labels, null for a field without one. */
  variants?: Variant[];
}

export interface Variant {
  name: string;
  labels: Array<string | null>;
}

export type ScriptParse =
  /** `nested`: the statements inside the items — in function bodies, blocks, anonymous functions — in no set order. */
  | { ok: true; items: ScriptItem[]; nested: ScriptItem[] }
  /** Where parsing stopped, in UTF-16 code units; null when the source ended too soon. */
  | { ok: false; offset: number | null };

export interface ScriptParser {
  parse(source: string): ScriptParse;
}

type GleamClass = abstract new (...args: never[]) => object;

/** What the parser needs of glance.mjs; the rest of its exports stay unused. */
interface GlanceModule {
  script(source: string): { isOk(): boolean; 0: unknown };
  ScriptImport: GleamClass;
  ScriptCustomType: GleamClass;
  ScriptTypeAlias: GleamClass;
  ScriptConstant: GleamClass;
  ScriptFunction: GleamClass;
  ScriptStatement: GleamClass;
  Assignment: GleamClass;
  LetAssert: GleamClass;
  Use: GleamClass;
  Assert: GleamClass;
  Expression: GleamClass;
  Call: GleamClass;
  FieldAccess: GleamClass;
  Variable: GleamClass;
  BinaryOperator: GleamClass;
  Pipe: GleamClass;
  Echo: GleamClass;
  Public: GleamClass;
  Named: GleamClass;
  LabelledVariantField: GleamClass;
  UnexpectedToken: GleamClass;
}

/** gleam/io's functions that write text; a top-level call to one shows its output, not its Nil. */
const PRINT_FUNCTIONS: ReadonlySet<string> = new Set(['print', 'println', 'print_error', 'println_error']);

/** A field of a Gleam value: its label, or its position for an unlabelled one. */
function field(value: unknown, key: string): unknown {
  if (typeof value !== 'object' || value === null || !(key in value)) throw new Error(`glance value without the field ${key}`);
  return Reflect.get(value, key);
}

const isGleamList = (value: unknown): value is { toArray(): unknown[] } =>
  typeof value === 'object' && value !== null && 'toArray' in value && typeof value.toArray === 'function';

const toArray = (list: unknown): unknown[] => {
  if (!isGleamList(list)) throw new Error('glance value is not a list');
  return list.toArray();
};

function spanOf(node: unknown): Span {
  const location = field(node, 'location');
  const start = field(location, 'start');
  const end = field(location, 'end');
  if (typeof start !== 'number' || typeof end !== 'number') throw new Error('glance span without offsets');
  return { start, end };
}

/** gleam/option's Some(x) → x; None → undefined. */
function optionValue(option: unknown): unknown {
  return typeof option === 'object' && option !== null && '0' in option ? Reflect.get(option, '0') : undefined;
}

/** How this script names gleam/io's print functions: the module's alias and unqualified imports. */
interface PrintNames {
  modules: Set<string>;
  functions: Set<string>;
}

function printNames(glance: GlanceModule, items: unknown[]): PrintNames {
  const names: PrintNames = { modules: new Set(), functions: new Set() };
  for (const item of items) {
    if (!(item instanceof glance.ScriptImport)) continue;
    const imported = field(field(item, '0'), 'definition');
    if (field(imported, 'module') !== 'gleam/io') continue;
    const alias = optionValue(field(imported, 'alias'));
    names.modules.add(alias instanceof glance.Named ? String(field(alias, '0')) : 'io');
    for (const unqualified of toArray(field(imported, 'unqualified_values'))) {
      const name = String(field(unqualified, 'name'));
      if (PRINT_FUNCTIONS.has(name)) names.functions.add(String(optionValue(field(unqualified, 'alias')) ?? name));
    }
  }
  return names;
}

/** Whether an expression names one of gleam/io's print functions: `io.println`, or `println` imported unqualified. */
function isPrintFunction(glance: GlanceModule, expression: unknown, names: PrintNames): boolean {
  if (expression instanceof glance.Variable) return names.functions.has(String(field(expression, 'name')));
  if (!(expression instanceof glance.FieldAccess)) return false;
  const container = field(expression, 'container');
  return container instanceof glance.Variable && names.modules.has(String(field(container, 'name'))) && PRINT_FUNCTIONS.has(String(field(expression, 'label')));
}

/** An expression that only writes: `io.println(x)`, `x |> io.println`, `echo x`. */
function prints(glance: GlanceModule, expression: unknown, names: PrintNames): boolean {
  if (expression instanceof glance.Echo) return true;
  if (expression instanceof glance.Call) return isPrintFunction(glance, field(expression, 'function'), names);
  if (expression instanceof glance.BinaryOperator && field(expression, 'name') instanceof glance.Pipe) {
    const right = field(expression, 'right');
    return isPrintFunction(glance, right, names) || (right instanceof glance.Call && isPrintFunction(glance, field(right, 'function'), names));
  }
  return false;
}

/** A statement as an item, or undefined for anything else. */
function statementItem(glance: GlanceModule, statement: unknown, names: PrintNames): ScriptItem | undefined {
  // An expression statement wraps the expression, which carries the span.
  if (statement instanceof glance.Expression) {
    const expression = field(statement, '0');
    const span = spanOf(expression);
    return { kind: 'expression', ...span, value: span, prints: prints(glance, expression, names) };
  }
  if (statement instanceof glance.Use) return { kind: 'use', ...spanOf(statement) };
  if (statement instanceof glance.Assert) return { kind: 'assert', ...spanOf(statement) };
  if (statement instanceof glance.Assignment) {
    return {
      kind: field(statement, 'kind') instanceof glance.LetAssert ? 'let-assert' : 'let',
      ...spanOf(statement),
      value: spanOf(field(statement, 'value')),
      pattern: spanOf(field(statement, 'pattern')),
    };
  }
  return undefined;
}

/** Every statement under a node, found by walking glance's values: lists, and the fields of each constructor. */
function nestedStatements(glance: GlanceModule, root: unknown, names: PrintNames, into: ScriptItem[]): void {
  const visit = (value: unknown, isRoot: boolean): void => {
    if (typeof value !== 'object' || value === null) return;
    if (!isRoot) {
      const statement = statementItem(glance, value, names);
      if (statement) into.push(statement);
    }
    const children = isGleamList(value) ? value.toArray() : Object.values(value);
    for (const child of children) visit(child, false);
  };
  visit(root, true);
}

/** A custom type's variants, for the labels of its records on the BEAM. */
function variantsOf(glance: GlanceModule, customType: unknown): Variant[] {
  return toArray(field(customType, 'variants')).map((variant) => ({
    name: String(field(variant, 'name')),
    labels: toArray(field(variant, 'fields')).map((item) => (item instanceof glance.LabelledVariantField ? String(field(item, 'label')) : null)),
  }));
}

function definitionItem(glance: GlanceModule, item: unknown): ScriptItem | undefined {
  if (item instanceof glance.ScriptCustomType) {
    const definition = field(field(item, '0'), 'definition');
    return { kind: 'custom-type', ...spanOf(definition), variants: variantsOf(glance, definition) };
  }
  const definitions: Array<[GleamClass, ScriptItemKind]> = [
    [glance.ScriptImport, 'import'],
    [glance.ScriptTypeAlias, 'type-alias'],
    [glance.ScriptConstant, 'constant'],
  ];
  for (const [type, kind] of definitions) {
    if (item instanceof type) return { kind, ...spanOf(field(field(item, '0'), 'definition')) };
  }
  if (!(item instanceof glance.ScriptFunction)) return undefined;
  const definition = field(field(item, '0'), 'definition');
  return { kind: 'function', ...spanOf(definition), name: String(field(definition, 'name')), isPublic: field(definition, 'publicity') instanceof glance.Public };
}

/** Loads the vendored glance fork once; parsing is synchronous after that. */
export async function loadScriptParser(vendor: VendorLayout = vendorPaths): Promise<ScriptParser> {
  const glance: GlanceModule = await import(pathToFileURL(path.join(vendor.stdlibJavaScript, 'glance.mjs')).href);
  return {
    parse(source) {
      const result = glance.script(source);
      if (result.isOk()) {
        const raw = toArray(result[0]);
        const names = printNames(glance, raw);
        const items: ScriptItem[] = [];
        const nested: ScriptItem[] = [];
        for (const item of raw) {
          const parsed = definitionItem(glance, item) ?? (item instanceof glance.ScriptStatement ? statementItem(glance, field(item, '0'), names) : undefined);
          if (!parsed) throw new Error('glance gave an item of no known kind');
          items.push(parsed);
          // A top-level statement is an item; only what lies inside it is nested.
          nestedStatements(glance, item instanceof glance.ScriptStatement ? field(item, '0') : item, names, nested);
        }
        return { ok: true, items, nested };
      }
      const error = result[0];
      if (!(error instanceof glance.UnexpectedToken)) return { ok: false, offset: null };
      const offset = field(field(error, 'position'), 'byte_offset');
      return { ok: false, offset: typeof offset === 'number' ? offset : null };
    },
  };
}
