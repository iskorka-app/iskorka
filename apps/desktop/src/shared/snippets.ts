// Snippets. Each is a Markdown file in the snippets folder: front matter
// with name and description, then the body in the first fenced code block,
// whose info string is the body's language. Main owns the folder; the
// renderer gets the whole list and every change of it.

import type { Language } from './drafts.ts';

export const SNIPPETS_LIST_CHANNEL = 'snippets:list';
/** Main → renderer: the whole list, after any change. */
export const SNIPPETS_CHANGED_CHANNEL = 'snippets:changed';
export const SNIPPET_CREATE_CHANNEL = 'snippets:create';
export const SNIPPET_UPDATE_CHANNEL = 'snippets:update';
/** Main asks the user first; answers whether the snippet is gone. */
export const SNIPPET_DELETE_CHANNEL = 'snippets:delete';

export interface SnippetFields {
  /** Shown in the panel and the completion list; any characters but line breaks. */
  name: string;
  description: string;
  /** The info string of the body's code block: ts, tsx, js, jsx, elixir or gleam (others are kept, but offered nowhere). */
  language: string;
  body: string;
}

export interface Snippet extends SnippetFields {
  /** The file's name in the snippets folder: what identifies the snippet. */
  id: string;
}

/** Export and import: main asks for the file; null when the user cancels. */
export const SNIPPETS_EXPORT_CHANNEL = 'snippets:export';
export const SNIPPETS_IMPORT_CHANNEL = 'snippets:import';

export type SnippetsExportResult = { ok: true; file: string; count: number } | { ok: false; error: string };
/** Skipped: the same snippet is there already, or the user kept the existing one of that name. */
export type SnippetsImportResult = { ok: true; imported: number; replaced: number; skipped: number } | { ok: false; error: string };
/** What an imported snippet does when its name is taken by a different one. */
export type TakenNameChoice = 'keep-both' | 'replace' | 'skip';

/** A change answers the new list, or why it was refused (a taken name, a full disk). */
export type SnippetsResult = { ok: true; snippets: Snippet[] } | { ok: false; error: string };

export const MAX_SNIPPET_NAME_LENGTH = 100;
export const MAX_SNIPPET_DESCRIPTION_LENGTH = 500;
export const MAX_SNIPPET_BODY_LENGTH = 1_000_000;
/** Longer slugs are cut; the file name only needs to be recognisable. */
const MAX_SLUG_LENGTH = 60;
export const SNIPPET_FILE_EXTENSION = '.md';

const LANGUAGE_ALIASES: Readonly<Record<string, string>> = { typescript: 'ts', javascript: 'js', ex: 'elixir', exs: 'elixir' };
const TYPESCRIPT_LANGUAGES = new Set(['ts', 'tsx']);
const JAVASCRIPT_LANGUAGES = new Set(['js', 'jsx']);

export const isSnippetName = (value: unknown): value is string =>
  typeof value === 'string' && value.trim() === value && value.length > 0 && value.length <= MAX_SNIPPET_NAME_LENGTH && !/[\r\n]/.test(value);

export const isSnippetDescription = (value: unknown): value is string =>
  typeof value === 'string' && value.length <= MAX_SNIPPET_DESCRIPTION_LENGTH && !/[\r\n]/.test(value);

export function isSnippetFields(value: unknown): value is SnippetFields {
  if (typeof value !== 'object' || value === null) return false;
  const { name, description, language, body } = value as Record<string, unknown>;
  return (
    isSnippetName(name) &&
    isSnippetDescription(description) &&
    typeof language === 'string' &&
    /^[\w+-]{1,20}$/.test(language) &&
    typeof body === 'string' &&
    body.length <= MAX_SNIPPET_BODY_LENGTH
  );
}

/** The same name in another case is the same name: the completion list could not tell them apart. */
export const sameSnippetName = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();

/** The same snippet under one name: importing it again changes nothing. */
export const sameSnippetContent = (a: SnippetFields, b: SnippetFields): boolean => a.description === b.description && a.language === b.language && a.body === b.body;

/** The file name a snippet gets: `Fetch JSON` → `fetch-json`. */
export function snippetSlug(name: string): string {
  const slug = name
    .normalize('NFC')
    .toLowerCase()
    .replace(/[^\p{Letter}\p{Number}]+/gu, '-')
    .slice(0, MAX_SLUG_LENGTH)
    .replace(/^-+|-+$/g, '');
  return slug || 'snippet';
}

/** The snippet language for code of a tab's language. */
export const snippetLanguageOf = (language: Language): string => ({ javascript: 'js', typescript: 'ts', elixir: 'elixir', gleam: 'gleam' })[language];

/**
 * TypeScript bodies only in TypeScript tabs (their types are errors in
 * JavaScript); JavaScript bodies in both; Elixir and Gleam bodies only in tabs of their language.
 */
export function snippetFits(snippetLanguage: string, language: Language): boolean {
  if (language === 'elixir' || language === 'gleam') return snippetLanguage === language;
  return JAVASCRIPT_LANGUAGES.has(snippetLanguage) || (language === 'typescript' && TYPESCRIPT_LANGUAGES.has(snippetLanguage));
}

// Front matter values are raw text after `key:`. A value that would read
// differently raw (edge spaces, a leading quote) is written as a JSON string,
// and a quoted value is read back as one, as YAML would.
function frontMatterValue(raw: string): string {
  const value = raw.trim();
  if (value.length >= 2 && value.startsWith('"') && value.endsWith('"')) {
    try {
      const parsed: unknown = JSON.parse(value);
      if (typeof parsed === 'string') return parsed;
    } catch {
      return value;
    }
  }
  if (value.length >= 2 && value.startsWith("'") && value.endsWith("'")) return value.slice(1, -1).replaceAll("''", "'");
  return value;
}

const writtenValue = (value: string): string => (value.trim() !== value || /^["']/.test(value) ? JSON.stringify(value) : value);

const FENCE_OPEN = /^(`{3,}|~{3,})\s*([^`\s]*)[^`]*$/;

const linesOf = (text: string): string[] => text.replace(/^\uFEFF/, '').split(/\r?\n/);
const isFrontMatterFence = (line: string | undefined): boolean => line?.trim() === '---';

/**
 * Reads the snippet whose front matter starts at line `start`; `next` is the
 * line after its code block. In a file of several snippets (an export), the
 * next front matter ends the search for a code block.
 */
function readSnippetAt(lines: readonly string[], start: number, several: boolean): { fields: SnippetFields | null; next: number } {
  const fields: Record<string, string> = {};
  let index = start;
  if (isFrontMatterFence(lines[index])) {
    const end = lines.findIndex((line, at) => at > index && isFrontMatterFence(line));
    if (end < 0) return { fields: null, next: lines.length };
    for (const line of lines.slice(index + 1, end)) {
      const colon = line.indexOf(':');
      if (colon > 0) fields[line.slice(0, colon).trim().toLowerCase()] = frontMatterValue(line.slice(colon + 1));
    }
    index = end + 1;
  }
  for (; index < lines.length; index += 1) {
    if (several && isFrontMatterFence(lines[index])) return { fields: null, next: index };
    const open = FENCE_OPEN.exec(lines[index] ?? '');
    if (!open) continue;
    const fence = open[1] ?? '```';
    const closer = new RegExp(`^${fence[0] === '`' ? '`' : '~'}{${fence.length},}\\s*$`);
    const close = lines.findIndex((line, at) => at > index && closer.test(line));
    // An unclosed block runs to the end of the file, as in Markdown.
    const body = lines.slice(index + 1, close < 0 ? lines.length : close).join('\n');
    const info = (open[2] ?? '').toLowerCase();
    const name = fields.name ?? '';
    const next = close < 0 ? lines.length : close + 1;
    if (!isSnippetName(name)) return { fields: null, next };
    return { fields: { name, description: fields.description ?? '', language: LANGUAGE_ALIASES[info] ?? (info || 'ts'), body }, next };
  }
  return { fields: null, next: lines.length };
}

/** Reads a snippet file; null when it has no name or no code block. */
export function parseSnippet(text: string): SnippetFields | null {
  return readSnippetAt(linesOf(text), 0, false).fields;
}

/** Every snippet of a file that holds several, one after another; the ones without a name or a code block are left out. */
export function parseSnippets(text: string): SnippetFields[] {
  const lines = linesOf(text);
  const found: SnippetFields[] = [];
  let index = lines.findIndex(isFrontMatterFence);
  while (index >= 0) {
    const { fields, next } = readSnippetAt(lines, index, true);
    if (fields) found.push(fields);
    index = lines.findIndex((line, at) => at >= next && isFrontMatterFence(line));
  }
  return found;
}

/** The file of a snippet; parseSnippet reads it back exactly. */
export function snippetText({ name, description, language, body }: SnippetFields): string {
  // Longer than any run of backticks in the body, so no line of it closes the block.
  const longestRun = Math.max(0, ...Array.from(body.matchAll(/`+/g), (match) => match[0].length));
  const fence = '`'.repeat(Math.max(3, longestRun + 1));
  return `---\nname: ${writtenValue(name)}\ndescription: ${writtenValue(description)}\n---\n\n${fence}${language}\n${body}\n${fence}\n`;
}

/** One file of several snippets (an export); parseSnippets reads them back. */
export const snippetsText = (snippets: readonly SnippetFields[]): string => snippets.map(snippetText).join('\n');
