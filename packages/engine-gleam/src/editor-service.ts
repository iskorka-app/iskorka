import { fileURLToPath } from 'node:url';

import type { CompileTarget } from './compiler.ts';
import { editorModule, moduleAsItIs } from './editor-module.ts';
import type { EditorModule, EditorPosition } from './editor-module.ts';
import { EditorServer } from './editor-server.ts';
import type { EditorServerOptions } from './editor-server.ts';
import { isSameFile, readPackageSource } from './package-source.ts';
import type { EditorSource } from './package-source.ts';

// What the editor of a Gleam tab knows of its code, from the language server
// of the app's gleam (editor-server.ts), in the tab's own lines. Each target
// has a server: the compiler knows a function by the target it compiles for.

export type { EditorPosition } from './editor-module.ts';
export type { EditorSource } from './package-source.ts';

export interface EditorRange {
  start: EditorPosition;
  end: EditorPosition;
}

/** A request about a tab's code. */
export interface EditorQuery {
  /** Names the tab. */
  tab: string;
  source: string;
  position: EditorPosition;
  target: CompileTarget;
  /** The code is not the tab's but a package's, opened from it (EditorSource): a module as it is, never a script. */
  isPackageSource?: boolean;
}

export interface EditorCompletion {
  label: string;
  /** The protocol's CompletionItemKind. */
  kind: number;
  /** The type. */
  detail?: string;
  /** Markdown. */
  documentation?: string;
  /** The module it comes from, when that is not imported yet. */
  module?: string;
  sortText?: string;
  /** What to insert over `range`, or over the word at the cursor when there is none. */
  text: string;
  range?: EditorRange;
  /** Other changes that go with it: the import of its module. */
  edits: EditorEdit[];
}

export interface EditorEdit {
  range: EditorRange;
  text: string;
}

/** What a name is: its type and docs, as markdown. */
export interface EditorHover {
  text: string;
  range?: EditorRange;
}

/** The function whose call is being typed. */
export interface EditorSignature {
  /** `int.add(Int, Int) -> Int` */
  label: string;
  documentation?: string;
  /** Each parameter's place in the label. */
  parameters: Array<[start: number, end: number]>;
  activeParameter: number;
}

/** Where a name is defined: in the code it was asked about, or in `source`. */
export interface EditorDefinition {
  range: EditorRange;
  source?: EditorSource;
}

export interface GleamEditorOptions extends Omit<EditorServerOptions, 'folder' | 'target'> {
  /** The folder of each target's server. */
  folders: Readonly<Record<CompileTarget, string>>;
}

/** Modules whose calls do not compile on JavaScript. */
const BEAM_ONLY_MODULE = /^gleam\/(?:erlang|otp)(?:\/|$)/;
/** A line up to the cursor that ends in a name being made up: what exists already is no help there. */
const ENDS_IN_NEW_NAME = /(?:^\s*(?:pub\s+)?(?:opaque\s+)?type\s+\w*|\b(?:let|fn|const|use|as)\s+[a-z_]\w*)$/;
const MODULE_KIND = 9;
const TAB_MODULE = 'main';

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;
/** The line at the cursor, up to it. */
const lineBefore = ({ source, position }: EditorQuery): string => source.split('\n')[position.line]?.slice(0, position.character) ?? '';
const textOf = (value: unknown): string | undefined => (typeof value === 'string' ? value : undefined);

function positionOf(value: unknown): EditorPosition | undefined {
  if (!isObject(value) || typeof value.line !== 'number' || typeof value.character !== 'number') return undefined;
  return { line: value.line, character: value.character };
}

function plainRangeOf(value: unknown): EditorRange | undefined {
  if (!isObject(value)) return undefined;
  const [start, end] = [positionOf(value.start), positionOf(value.end)];
  return start && end && { start, end };
}

/** A range of the module on the tab's lines; undefined when it touches a generated one. */
function rangeOf(value: unknown, module: EditorModule): EditorRange | undefined {
  const range = plainRangeOf(value);
  if (!range) return undefined;
  const { start, end } = range;
  const [startLine, endLine] = [module.toSource(start.line), module.toSource(end.line)];
  return startLine === null || endLine === null ? undefined : { start: { ...start, line: startLine }, end: { ...end, line: endLine } };
}

/** An import the server adds: where it says, or at the top of a tab whose first line in the module is generated. */
function importEdit(value: unknown, module: EditorModule): EditorEdit | undefined {
  const text = isObject(value) ? textOf(value.newText) : undefined;
  if (!isObject(value) || text === undefined) return undefined;
  const top = { line: 0, character: 0 };
  return { text, range: rangeOf(value.range, module) ?? { start: top, end: top } };
}

function completionOf(item: unknown, module: EditorModule): EditorCompletion | undefined {
  if (!isObject(item) || typeof item.label !== 'string') return undefined;
  const { label, textEdit, documentation, labelDetails } = item;
  const range = isObject(textEdit) ? rangeOf(textEdit.range, module) : undefined;
  if (isObject(textEdit) && !range) return undefined;
  const edits = Array.isArray(item.additionalTextEdits) ? item.additionalTextEdits.map((edit) => importEdit(edit, module)) : [];
  const detail = textOf(item.detail);
  const sortText = textOf(item.sortText);
  const docs = textOf(isObject(documentation) ? documentation.value : documentation);
  const from = isObject(labelDetails) ? textOf(labelDetails.description) : undefined;
  return {
    label,
    kind: typeof item.kind === 'number' ? item.kind : 0,
    text: (isObject(textEdit) ? textOf(textEdit.newText) : textOf(item.insertText)) ?? label,
    edits: edits.filter((edit) => edit !== undefined),
    ...(range ? { range } : {}),
    ...(detail === undefined ? {} : { detail }),
    ...(docs === undefined ? {} : { documentation: docs }),
    ...(sortText === undefined ? {} : { sortText }),
    ...(from === undefined || from === TAB_MODULE ? {} : { module: from }),
  };
}

function hoverOf(value: unknown, module: EditorModule): EditorHover | null {
  if (!isObject(value)) return null;
  const { contents } = value;
  const text = textOf(isObject(contents) ? contents.value : contents);
  if (text === undefined) return null;
  const range = rangeOf(value.range, module);
  return { text, ...(range ? { range } : {}) };
}

const isSpan = (value: unknown): value is [number, number] => Array.isArray(value) && value.length === 2 && value.every((offset) => typeof offset === 'number');

function signatureOf(value: unknown): EditorSignature | null {
  if (!isObject(value) || !Array.isArray(value.signatures)) return null;
  const signature: unknown = value.signatures[0];
  if (!isObject(signature) || typeof signature.label !== 'string') return null;
  const { label, documentation, parameters } = signature;
  const docs = textOf(isObject(documentation) ? documentation.value : documentation);
  return {
    label,
    parameters: Array.isArray(parameters) ? parameters.map((parameter: unknown) => (isObject(parameter) ? parameter.label : undefined)).filter(isSpan) : [],
    activeParameter: typeof value.activeParameter === 'number' ? value.activeParameter : 0,
    ...(docs === undefined ? {} : { documentation: docs }),
  };
}

/** Whether a completion brings in a module of the BEAM: its name after `import`, or an import added with it. */
const importsBeamModule = ({ label, kind, module, edits }: EditorCompletion): boolean =>
  (kind === MODULE_KIND && BEAM_ONLY_MODULE.test(label)) || (edits.length > 0 && module !== undefined && BEAM_ONLY_MODULE.test(module));

export class GleamEditorService {
  readonly #servers: Readonly<Record<CompileTarget, EditorServer>>;

  constructor({ folders, ...options }: GleamEditorOptions) {
    const serverFor = (target: CompileTarget): EditorServer => new EditorServer({ ...options, target, folder: folders[target] });
    this.#servers = { javascript: serverFor('javascript'), erlang: serverFor('erlang') };
  }

  async complete(query: EditorQuery): Promise<EditorCompletion[]> {
    if (ENDS_IN_NEW_NAME.test(lineBefore(query))) return [];
    const answer = await this.#ask('textDocument/completion', query);
    if (!Array.isArray(answer.result)) return [];
    return answer.result
      .map((item) => completionOf(item, answer.module))
      .filter((completion) => completion !== undefined)
      .filter((completion) => (query.target === 'erlang' || !importsBeamModule(completion)) && !(answer.module.isScript && completion.label === TAB_MODULE));
  }

  /** The type and docs of the name at a place; null when there is none. */
  async hover(query: EditorQuery): Promise<EditorHover | null> {
    const answer = await this.#ask('textDocument/hover', query);
    return hoverOf(answer.result, answer.module);
  }

  /** The function whose arguments are being typed at a place; null outside a call. */
  async signature(query: EditorQuery): Promise<EditorSignature | null> {
    // Right after a call the server still answers with it.
    if (lineBefore(query).endsWith(')')) return null;
    const answer = await this.#ask('textDocument/signatureHelp', query);
    return signatureOf(answer.result);
  }

  /** Where the name at a place is defined; null when that is not known, or nowhere to be seen. */
  async definition(query: EditorQuery): Promise<EditorDefinition | null> {
    const { result, module } = await this.#ask('textDocument/definition', query);
    const location: unknown = Array.isArray(result) ? result[0] : result;
    if (!isObject(location) || typeof location.uri !== 'string' || !URL.canParse(location.uri) || new URL(location.uri).protocol !== 'file:') return null;
    const file = fileURLToPath(location.uri);
    if (await isSameFile(file, this.#servers[query.target].moduleFile)) {
      const range = rangeOf(location.range, module);
      return range ? { range } : null;
    }
    const [range, source] = [plainRangeOf(location.range), await readPackageSource(file)];
    return range && source ? { range, source } : null;
  }

  /** The installed packages changed, or a change failed half way: the next request has them as they are now. */
  packagesChanged(): Promise<void> {
    return this.stop();
  }

  /** Ends the servers; the next request starts one again. */
  async stop(): Promise<void> {
    await Promise.all(Object.values(this.#servers).map((server) => server.stop()));
  }

  async #ask(method: string, { tab, source, position, target, isPackageSource = false }: EditorQuery): Promise<{ result: unknown; module: EditorModule }> {
    const module = isPackageSource ? moduleAsItIs(source) : editorModule(source, position);
    const result = await this.#servers[target].ask(method, tab, module.text, { line: module.toModule(position.line), character: position.character });
    return { result, module };
  }
}
