import { DEFINITION, ITEM_START } from './item-lines.ts';

// A tab as the module the language server reads. The runs' wrapper
// (script-mode.ts) needs code that parses; code being typed rarely does. So a
// script is split here by its lines alone: definitions stay at the top level,
// everything else goes into a `pub fn main`, and what an item lacks to parse
// (a closing bracket, a value after `=`) is added at its end. Whole lines
// move and none is split, so columns stay as they are up to the cursor.
//
// Known limit: a line of a multi-line string that starts in the first column
// and looks like an item is taken for one. Only what the editor offers
// suffers; the runs do not use this.

/** A place in the text, as the language server counts: from 0, in UTF-16 code units. */
export interface EditorPosition {
  line: number;
  character: number;
}

export interface EditorModule {
  text: string;
  /** Whether `main` is generated: the tab has none of its own. */
  isScript: boolean;
  /** The module's line of a line of the tab. */
  toModule(line: number): number;
  /** The tab's line of a line of the module; null for a generated one. */
  toSource(line: number): number | null;
}

/** Some lines of the tab that belong together: an item with the comments above it. */
interface Item {
  isDefinition: boolean;
  /** Its lines' numbers in the tab. */
  lines: number[];
}

const BLANK = /^\s*$/;
const BLANK_OR_COMMENT = /^\s*(?:\/\/.*)?$/;
const OWN_MAIN = /^pub\s+fn\s+main\s*\(/;
const MAIN_OPENING = 'pub fn main() {';
const MAIN_CLOSING = '}';
/** For a main without statements: Gleam has no empty function bodies. */
const EMPTY_BODY = 'Nil';
/** Stands for the name not typed yet, after a dot or in an import. */
const MISSING_NAME = 'x';
/** Stands for the value not typed yet; it has any type. */
const MISSING_VALUE = ' todo';
/** Code that ends in a dot a name should follow: not a float (`1.`) nor a spread (`..`). */
const ENDS_IN_DOT = /[\w)\]}]\.$/;
const ENDS_IN_FLOAT = /(?:^|[^\w.])\d[\d_]*\.$/;
/** Code that ends in an operator a value should follow; `>>` closes a bit array. */
const ENDS_IN_OPERATOR = /(?:=|->|<-|\|>|<>|&&|\|\||[+*/<-]\.?|(?<!>)>\.?|%)$/;

const CLOSING: Readonly<Record<string, string>> = { '(': ')', '[': ']', '{': '}', '<<': '>>' };

/** An import whose module is not named yet, in full or after a slash. */
const ENDS_IN_IMPORT = /(?:^|\n)import(?:\s+|\s[^\n]*\/)$/;

const lacksName = (code: string): boolean => (ENDS_IN_DOT.test(code) && !ENDS_IN_FLOAT.test(code)) || ENDS_IN_IMPORT.test(code);

/** The closing brackets `text` lacks, innermost first, and where its code ends: before a last comment and spaces. */
function scan(text: string): { closing: string; codeEnd: number } {
  const open: string[] = [];
  let codeEnd = 0;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index] ?? '';
    if (char === '/' && text[index + 1] === '/') {
      while (index + 1 < text.length && text[index + 1] !== '\n') index += 1;
      continue;
    }
    if (/\s/.test(char)) continue;
    if (char === '"') {
      for (index += 1; index < text.length && text[index] !== '"'; index += 1) if (text[index] === '\\') index += 1;
    } else {
      const pair = text.slice(index, index + 2);
      const bracket = pair === '<<' || pair === '>>' ? pair : char;
      const closing = CLOSING[bracket];
      if (closing !== undefined) open.push(closing);
      else if (bracket === open.at(-1)) open.pop();
      index += bracket.length - 1;
    }
    codeEnd = Math.min(index + 1, text.length);
  }
  return { closing: open.reverse().join(''), codeEnd };
}

/** An item's text with what it lacks to parse; it keeps its number of lines. `cursor` is an offset into it. */
function repaired(text: string, cursor: number | undefined): string {
  const typed = cursor !== undefined && lacksName(text.slice(0, cursor)) && !/^\w/.test(text.slice(cursor)) ? text.slice(0, cursor) + MISSING_NAME + text.slice(cursor) : text;
  const { closing, codeEnd } = scan(typed);
  // Not before the cursor, whose column would move: `int.add(1, |` closes after the space.
  const end = cursor !== undefined && cursor > codeEnd ? cursor : codeEnd;
  const code = typed.slice(0, codeEnd);
  const missing = lacksName(code) ? MISSING_NAME : ENDS_IN_OPERATOR.test(code) ? MISSING_VALUE : '';
  return typed.slice(0, end) + missing + closing + typed.slice(end);
}

/** The tab's lines as items, in order. */
function itemsOf(lines: readonly string[], cursorLine: number): Item[] {
  const items: Item[] = [];
  /** Blank lines and comments, which go with the item after them. */
  let held: number[] = [];
  const isOpen = (item: Item): boolean => scan(item.lines.map((line) => lines[line]).join('\n')).closing !== '';
  const startItem = (line: number, isDefinition: boolean): void => {
    items.push({ isDefinition, lines: [...held, line] });
    held = [];
  };
  lines.forEach((text, line) => {
    const current = items.at(-1);
    if (line === cursorLine && BLANK.test(text)) {
      // What is typed here goes on with an item still open, or is a statement.
      if (current && isOpen(current)) {
        current.lines.push(...held, line);
        held = [];
      } else startItem(line, false);
    } else if (BLANK_OR_COMMENT.test(text)) held.push(line);
    else if (!current || ITEM_START.test(text)) startItem(line, DEFINITION.test(text));
    else {
      current.lines.push(...held, line);
      held = [];
    }
  });
  const last = items.at(-1);
  if (last) last.lines.push(...held);
  else if (held.length > 0) items.push({ isDefinition: false, lines: held });
  return items;
}

/** A module that needs nothing done to it. */
export const moduleAsItIs = (text: string): EditorModule => ({ text, isScript: false, toModule: (line) => line, toSource: (line) => line });

/** `source`, in which the cursor or the pointer is at `position`, as a module that parses if it can be made to. */
export function editorModule(source: string, position: EditorPosition): EditorModule {
  const lines = source.split(/\r?\n/);
  const items = itemsOf(lines, position.line);
  for (const { lines: own } of items) {
    const at = own.indexOf(position.line);
    const cursor = at === -1 ? undefined : own.slice(0, at).reduce((offset, line) => offset + (lines[line]?.length ?? 0) + 1, 0) + position.character;
    const text = repaired(own.map((line) => lines[line]).join('\n'), cursor).split('\n');
    own.forEach((line, index) => {
      lines[line] = text[index] ?? '';
    });
  }
  if (lines.some((line) => OWN_MAIN.test(line))) return moduleAsItIs(lines.join('\n'));

  const linesOf = (isDefinition: boolean): number[] => items.filter((item) => item.isDefinition === isDefinition).flatMap((item) => item.lines);
  const statements = linesOf(false);
  const isEmpty = statements.every((line) => BLANK_OR_COMMENT.test(lines[line] ?? ''));
  const generated = (text: string) => ({ text, line: null });
  const kept = (line: number) => ({ text: lines[line] ?? '', line });
  const module = [...linesOf(true).map(kept), generated(MAIN_OPENING), ...statements.map(kept), ...(isEmpty ? [generated(EMPTY_BODY)] : []), generated(MAIN_CLOSING), generated('')];
  const moduleLines = new Map(module.flatMap(({ line }, index) => (line === null ? [] : [[line, index] as const])));
  return {
    text: module.map(({ text }) => text).join('\n'),
    isScript: true,
    toModule: (line) => moduleLines.get(line) ?? 0,
    toSource: (line) => module[line]?.line ?? null,
  };
}
