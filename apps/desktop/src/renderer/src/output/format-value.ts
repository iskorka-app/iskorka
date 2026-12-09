import type { Entry, ValueNode } from '@iskorka/engine-protocol';

// One-line text for a value preview tree, close to what Node and DevTools
// print. Containers the engine cut at the preview depth show `…`. The text is
// built as tokens tagged with the kind of value they show, so the output can
// colour them in the theme's syntax colours without parsing the text again.

const IDENTIFIER = /^[A-Za-z_$][\w$]*$/;

/**
 * How values are written: as Node and DevTools print them, or as Elixir's
 * inspect does: `nil`, `:ok`, `{:ok, 1}`,
 * `%{a: 1}`, `%URI{…}`, `"text"`. The tab's language decides.
 */
export type Notation = 'js' | 'elixir' | 'gleam';

/** What a token shows; each kind has a syntax colour of the theme. */
export type TokenKind = 'string' | 'number' | 'constant' | 'keyword' | 'function' | 'type' | 'property' | 'regexp' | 'error' | 'muted';

export interface ValueToken {
  text: string;
  /** Absent for punctuation and plain text, which keep the colour of the output. */
  kind?: TokenKind;
}

/** Collects tokens, merging neighbours of the same kind so the output renders fewer elements. */
class TokenList {
  readonly tokens: ValueToken[] = [];

  add(text: string, kind?: TokenKind): void {
    if (!text) return;
    const last = this.tokens.at(-1);
    if (last && last.kind === kind) last.text += text;
    else this.tokens.push(kind ? { text, kind } : { text });
  }
}

const joinTokens = (tokens: readonly ValueToken[]): string => tokens.map((token) => token.text).join('');

function addMore(out: TokenList, shown: number, total: number): void {
  if (total <= shown) return;
  if (shown > 0) out.add(', ');
  out.add(`…${total - shown} more`, 'muted');
}

function addKey(out: TokenList, key: string): void {
  out.add(IDENTIFIER.test(key) ? key : `'${key}'`, 'property');
}

function addTruncation(out: TokenList, node: Extract<ValueNode, { kind: 'string' }>): void {
  if (node.length !== undefined) out.add(`… (+${node.length - node.value.length} chars)`, 'muted');
  else if (node.byteLength !== undefined) out.add(`… (${node.byteLength} bytes)`, 'muted');
}

function addFunction(out: TokenList, node: Extract<ValueNode, { kind: 'function' }>): void {
  if (node.isClass) {
    out.add('class ', 'keyword');
    out.add(node.name || 'anonymous', 'type');
    return;
  }
  out.add(`${node.isAsync ? 'async ' : ''}ƒ${node.isGenerator ? '*' : ''}`, 'keyword');
  out.add(' ');
  out.add(node.name || 'anonymous', 'function');
  out.add('()');
}

/** HTML elements that never have content, written without a closing tag. */
const VOID_ELEMENTS = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'source', 'track', 'wbr']);
const DOM_TEXT = 3;
const DOM_CDATA = 4;
const DOM_COMMENT = 8;
const DOM_DOCTYPE = 10;

/** A DOM node the way DevTools writes it: `<h1 class="title">Hi</h1>`, `<ul>…</ul>`, `"text"`, `<!-- note -->`. */
function addDomNode(out: TokenList, node: Extract<ValueNode, { kind: 'node' }>): void {
  if (node.nodeType === DOM_TEXT || node.nodeType === DOM_CDATA) {
    out.add(JSON.stringify(node.text ?? ''), 'string');
    return;
  }
  if (node.nodeType === DOM_COMMENT) {
    out.add(`<!--${node.text ?? ''}-->`, 'muted');
    return;
  }
  if (node.nodeType === DOM_DOCTYPE) {
    out.add(`<!DOCTYPE ${node.name}>`, 'muted');
    return;
  }
  if (node.name.startsWith('#')) {
    out.add(node.name, 'type');
    return;
  }
  out.add('<');
  out.add(node.name, 'keyword');
  for (const { name, value } of node.attributes ?? []) {
    out.add(' ');
    out.add(name, 'property');
    out.add('=');
    out.add(JSON.stringify(value), 'string');
  }
  out.add('>');
  if (VOID_ELEMENTS.has(node.name) && node.childCount === 0) return;
  if (node.text !== undefined) out.add(node.text);
  else if (node.childCount > 0) out.add('…', 'muted');
  out.add('</');
  out.add(node.name, 'keyword');
  out.add('>');
}

/** Items of an array or a set, separated by commas, with the count of the ones left out. */
function addItems(out: TokenList, items: readonly ValueNode[], total: number, notation: Notation = 'js'): void {
  items.forEach((item, index) => {
    if (index > 0) out.add(', ');
    addValue(out, item, notation);
  });
  addMore(out, items.length, total);
}

/** Text between Elixir's double quotes, escaped as inspect does. */
const elixirEscape = (text: string): string =>
  text.replaceAll('\\', '\\\\').replaceAll('"', '\\"').replaceAll('\n', '\\n').replaceAll('\t', '\\t').replaceAll('\r', '\\r').replaceAll('#{', '\\#{');

/** A string inside a value, in Elixir's quotes and escapes; a cut one says how much is left. */
function addElixirString(out: TokenList, node: Extract<ValueNode, { kind: 'string' }>): void {
  out.add(`"${elixirEscape(node.value)}`, 'string');
  addTruncation(out, node);
  out.add('"', 'string');
}

/** `:ok` is a constant, `String` (an alias) a module. */
const addAtom = (out: TokenList, text: string): void => out.add(text, /^[A-Z]/.test(text) ? 'type' : 'constant');

/** The key of a keyword or a map with atom keys: `:ok` is written `ok:`, `:"a b"` as `"a b":`. */
export const atomKey = (text: string): string => `${text.startsWith(':') ? text.slice(1) : text}:`;

const isAtomNode = (node: ValueNode): node is Extract<ValueNode, { kind: 'atom' }> => node.kind === 'atom' && node.text.startsWith(':');

function addElixirList(out: TokenList, node: Extract<ValueNode, { kind: 'array' }>): void {
  const items = node.items;
  if (!items) {
    out.add(node.hint === 'charlist' ? '~c"…"' : '[…]', node.hint === 'charlist' ? 'string' : undefined);
    return;
  }
  if (node.hint === 'charlist') {
    const text = items.map((item) => (item.kind === 'number' ? String.fromCodePoint(Number(item.value)) : '?')).join('');
    out.add(`~c"${elixirEscape(text)}${items.length < node.length ? '…' : ''}"`, 'string');
    return;
  }
  out.add('[');
  if (node.typeName === 'ImproperList') {
    // The tail is the last item: [1, 2 | 3].
    items.forEach((item, index) => {
      if (index > 0) out.add(index === items.length - 1 ? ' | ' : ', ');
      addElixirValue(out, item);
    });
  } else if (node.hint === 'keyword') {
    items.forEach((item, index) => {
      if (index > 0) out.add(', ');
      const [key, value] = item.kind === 'tuple' ? (item.items ?? []) : [];
      if (key && value && key.kind === 'atom') {
        out.add(atomKey(key.text), 'property');
        out.add(' ');
        addElixirValue(out, value);
      } else addElixirValue(out, item);
    });
    addMore(out, items.length, node.length);
  } else {
    addItems(out, items, node.length, 'elixir');
  }
  out.add(']');
}

/** Elixir's notation of a value; kinds Elixir never sends fall back to the JS one. */
function addElixirValue(out: TokenList, node: ValueNode): void {
  switch (node.kind) {
    case 'null':
    case 'undefined':
      out.add('nil', 'constant');
      return;
    case 'bigint':
      out.add(node.value, 'number');
      return;
    case 'string':
      addElixirString(out, node);
      return;
    case 'atom':
      addAtom(out, node.text);
      return;
    case 'tuple':
      if (!node.items) {
        out.add('{…}');
        return;
      }
      out.add('{');
      addItems(out, node.items, node.size, 'elixir');
      out.add('}');
      return;
    case 'bytes':
      if (!node.items) {
        out.add('<<…>>');
        return;
      }
      out.add('<<');
      addItems(out, node.items, node.byteLength, 'elixir');
      out.add('>>');
      return;
    case 'ref':
      out.add(node.text, 'type');
      return;
    case 'array':
      addElixirList(out, node);
      return;
    case 'set':
      out.add(`${node.typeName ?? 'MapSet'}.new`, 'type');
      if (!node.items) {
        out.add('([…])');
        return;
      }
      out.add('([');
      addItems(out, node.items, node.size, 'elixir');
      out.add('])');
      return;
    case 'map': {
      if (!node.entries) {
        out.add('%{…}');
        return;
      }
      // `%{a: 1}` when every key is an atom, `%{"a" => 1}` otherwise, as Elixir prints them.
      const atomKeys = node.entries.every(({ key }) => isAtomNode(key));
      out.add('%{');
      node.entries.forEach(({ key, value }, index) => {
        if (index > 0) out.add(', ');
        if (atomKeys && key.kind === 'atom') {
          out.add(atomKey(key.text), 'property');
          out.add(' ');
        } else {
          addElixirValue(out, key);
          out.add(' => ');
        }
        addElixirValue(out, value);
      });
      addMore(out, node.entries.length, node.size);
      out.add('}');
      return;
    }
    case 'object': {
      if (node.repr !== undefined) {
        out.add(node.repr, 'constant');
        return;
      }
      const name = node.typeName ?? '';
      out.add('%');
      if (name) out.add(name, 'type');
      if (!node.properties) {
        out.add('{…}');
        return;
      }
      out.add('{');
      node.properties.forEach(({ key, value }, index) => {
        if (index > 0) out.add(', ');
        out.add(`${key}:`, 'property');
        out.add(' ');
        addElixirValue(out, value);
      });
      addMore(out, node.properties.length, node.size);
      out.add('}');
      return;
    }
    case 'regexp':
      out.add(`~r/${node.source}/${node.flags}`, 'regexp');
      return;
    case 'error':
      out.add(`%${node.name}{`, 'error');
      out.add('message:', 'property');
      out.add(' ');
      addElixirString(out, { kind: 'string', value: node.message });
      out.add('}', 'error');
      return;
    case 'function':
      out.add(node.name || 'fn', 'function');
      return;
    case 'opaque':
      out.add(node.typeName, 'type');
      return;
    default:
      addValue(out, node, 'js');
  }
}

const GLEAM_ESCAPES: Readonly<Record<string, string>> = { '\\': '\\\\', '"': '\\"', '\n': '\\n', '\r': '\\r', '\t': '\\t', '\f': '\\f' };
/** Below a space, a character Gleam writes by its code. */
const FIRST_PRINTABLE = 0x20;

/** Text between Gleam's double quotes, escaped as string.inspect does. */
const gleamEscape = (text: string): string =>
  Array.from(text, (char) => {
    const code = char.codePointAt(0) ?? FIRST_PRINTABLE;
    return GLEAM_ESCAPES[char] ?? (code < FIRST_PRINTABLE ? `\\u{${code.toString(16).toUpperCase()}}` : char);
  }).join('');

function addGleamString(out: TokenList, node: Extract<ValueNode, { kind: 'string' }>): void {
  out.add(`"${gleamEscape(node.value)}`, 'string');
  addTruncation(out, node);
  out.add('"', 'string');
}

/** `[a, b]` around Gleam items, `[…]` when the preview cut them. */
function addGleamItems(out: TokenList, open: string, close: string, items: readonly ValueNode[] | undefined, total: number): void {
  if (!items) {
    out.add(`${open}…${close}`);
    return;
  }
  out.add(open);
  addItems(out, items, total, 'gleam');
  out.add(close);
}

/**
 * Gleam's notation of a value, as string.inspect writes
 * it: a record is its variant, labelled fields by label, the others by
 * position; a tuple `#(…)`; a dict and a set as the calls that make them.
 */
function addGleamValue(out: TokenList, node: ValueNode): void {
  switch (node.kind) {
    case 'null':
    case 'undefined':
      out.add('Nil', 'constant');
      return;
    case 'boolean':
      out.add(node.value ? 'True' : 'False', 'constant');
      return;
    case 'string':
      addGleamString(out, node);
      return;
    case 'array':
      addGleamItems(out, '[', ']', node.items, node.length);
      return;
    case 'tuple':
      addGleamItems(out, '#(', ')', node.items, node.size);
      return;
    case 'bytes':
      addGleamItems(out, '<<', '>>', node.items, node.byteLength);
      return;
    case 'set':
      out.add('set.from_list', 'function');
      addGleamItems(out, '([', '])', node.items, node.size);
      return;
    case 'map':
      out.add('dict.from_list', 'function');
      if (!node.entries) {
        out.add('([…])');
        return;
      }
      out.add('([');
      node.entries.forEach(({ key, value }, index) => {
        if (index > 0) out.add(', ');
        out.add('#(');
        addGleamValue(out, key);
        out.add(', ');
        addGleamValue(out, value);
        out.add(')');
      });
      addMore(out, node.entries.length, node.size);
      out.add('])');
      return;
    case 'object': {
      if (node.repr !== undefined) {
        out.add(node.repr, node.typeName === 'fn' ? 'function' : 'constant');
        return;
      }
      out.add(node.typeName ?? 'Object', 'type');
      if (node.size === 0) return;
      if (!node.properties) {
        out.add('(…)');
        return;
      }
      out.add('(');
      node.properties.forEach(({ key, value }, index) => {
        if (index > 0) out.add(', ');
        // A field by position has no label to write.
        if (!/^\d+$/.test(key)) {
          out.add(`${key}:`, 'property');
          out.add(' ');
        }
        addGleamValue(out, value);
      });
      addMore(out, node.properties.length, node.size);
      out.add(')');
      return;
    }
    default:
      addValue(out, node, 'js');
  }
}

function addValue(out: TokenList, node: ValueNode, notation: Notation = 'js'): void {
  if (notation === 'elixir') {
    addElixirValue(out, node);
    return;
  }
  if (notation === 'gleam') {
    addGleamValue(out, node);
    return;
  }
  switch (node.kind) {
    // The BEAM's own kinds have only one way to be written.
    case 'atom':
    case 'tuple':
    case 'bytes':
    case 'ref':
      addElixirValue(out, node);
      return;
    case 'undefined':
    case 'null':
      out.add(node.kind, 'constant');
      return;
    case 'boolean':
      out.add(String(node.value), 'constant');
      return;
    case 'number':
      out.add(node.value, 'number');
      return;
    case 'bigint':
      out.add(`${node.value}n`, 'number');
      return;
    case 'string':
      out.add(`'${node.value}`, 'string');
      addTruncation(out, node);
      out.add("'", 'string');
      return;
    case 'symbol':
      out.add(`Symbol(${node.description})`, 'constant');
      return;
    case 'function':
      addFunction(out, node);
      return;
    case 'date':
      out.add(node.iso ?? 'Invalid Date', 'constant');
      return;
    case 'regexp':
      out.add(`/${node.source}/${node.flags}`, 'regexp');
      return;
    case 'error':
      out.add(`${node.name}: ${node.message}`, 'error');
      return;
    case 'promise':
      out.add('Promise', 'type');
      out.add(' {…}');
      return;
    case 'getter':
      out.add('(…)', 'muted');
      return;
    case 'circular':
      out.add(node.typeName ? `[Circular ${node.typeName}]` : '[Circular]', 'muted');
      return;
    case 'opaque':
      out.add(node.typeName, 'type');
      out.add(' {…}');
      return;
    case 'node':
      addDomNode(out, node);
      return;
    case 'array':
      if (!node.items) {
        out.add(`${node.typeName ?? 'Array'}(${node.length})`, 'type');
        return;
      }
      if (node.typeName) {
        out.add(`${node.typeName}(${node.length})`, 'type');
        out.add(' ');
      }
      out.add('[');
      addItems(out, node.items, node.length);
      out.add(']');
      return;
    case 'set':
      out.add(`${node.typeName ?? 'Set'}(${node.size})`, 'type');
      if (!node.items) {
        out.add(' {…}');
        return;
      }
      out.add(' {');
      addItems(out, node.items, node.size);
      out.add('}');
      return;
    case 'map':
      out.add(`${node.typeName ?? 'Map'}(${node.size})`, 'type');
      if (!node.entries) {
        out.add(' {…}');
        return;
      }
      out.add(' {');
      node.entries.forEach(({ key, value }, index) => {
        if (index > 0) out.add(', ');
        addValue(out, key);
        out.add(' => ');
        addValue(out, value);
      });
      addMore(out, node.entries.length, node.size);
      out.add('}');
      return;
    case 'object':
      if (node.typeName) {
        out.add(node.typeName, 'type');
        out.add(' ');
      }
      if (!node.properties) {
        out.add('{…}');
        return;
      }
      if (node.size === 0) {
        out.add('{}');
        return;
      }
      out.add('{ ');
      node.properties.forEach(({ key, value }, index) => {
        if (index > 0) out.add(', ');
        addKey(out, key);
        out.add(': ');
        addValue(out, value);
      });
      addMore(out, node.properties.length, node.size);
      out.add(' }');
  }
}

/** Top-level strings are shown without quotes and uncoloured, as console.log does. */
function addTopLevel(out: TokenList, node: ValueNode | undefined, notation: Notation): void {
  if (!node) return;
  if (node.kind !== 'string') {
    addValue(out, node, notation);
    return;
  }
  out.add(node.value);
  addTruncation(out, node);
}

export function valueTokens(node: ValueNode, notation: Notation = 'js'): ValueToken[] {
  const out = new TokenList();
  addValue(out, node, notation);
  return out.tokens;
}

export function formatValue(node: ValueNode, notation: Notation = 'js'): string {
  return joinTokens(valueTokens(node, notation));
}

export function formatTopLevel(node: ValueNode | undefined, notation: Notation = 'js'): string {
  const out = new TokenList();
  addTopLevel(out, node, notation);
  return joinTokens(out.tokens);
}

/** `undefined` from auto-log is hidden unless the Show Undefined setting is on. */
export function isHiddenEntry(entry: Entry, showUndefined = false): boolean {
  return !showUndefined && entry.source === 'auto-log' && entry.value?.kind === 'undefined';
}

interface FormattedEntry {
  tokens: ValueToken[];
  text: string;
}

// The output pane renders again on every editor scroll and measures entries by
// their text, so each entry (immutable once received) is formatted only once
// for each notation.
const formattedEntries: Record<Notation, WeakMap<Entry, FormattedEntry>> = { js: new WeakMap(), elixir: new WeakMap(), gleam: new WeakMap() };

function formatted(entry: Entry, notation: Notation): FormattedEntry {
  const cache = formattedEntries[notation];
  const cached = cache.get(entry);
  if (cached) return cached;
  const out = new TokenList();
  // Console entries print their arguments separated by spaces, like a terminal does.
  entry.args?.forEach((arg, index) => {
    if (index > 0) out.add(' ');
    addTopLevel(out, arg, notation);
  });
  // A probed value, or the term a console entry shows after its printed label (Elixir's IO.inspect, dbg).
  if (entry.value && entry.args?.length) out.add(' ');
  if (notation !== 'js' && entry.value) {
    // As iex and Gleam's echo write it: a string keeps its quotes, so `"nil"` is not `nil`.
    addValue(out, entry.value, notation);
  } else {
    addTopLevel(out, entry.value, notation);
  }
  const result = { tokens: out.tokens, text: joinTokens(out.tokens) };
  cache.set(entry, result);
  return result;
}

export function formatEntry(entry: Entry, notation: Notation = 'js'): string {
  return formatted(entry, notation).text;
}

export function entryTokens(entry: Entry, notation: Notation = 'js'): readonly ValueToken[] {
  return formatted(entry, notation).tokens;
}
