import path from 'node:path';
import { pathToFileURL } from 'node:url';

import type { CompileTarget } from './compiler.ts';
import { editorModule } from './editor-module.ts';
import type { EditorModule, EditorPosition } from './editor-module.ts';
import { EDITOR_MODULE_FILE, hasPackages, writeStoreProject, writeVendoredProject } from './editor-project.ts';
import { LanguageServer } from './language-server.ts';
import type { VendorLayout } from './vendor.ts';

// What the editor of a Gleam tab knows of its code, from the language server
// of the app's gleam. One server for the app: every request carries the tab's
// whole text as the one module `main`, so nothing of another tab stays in it.
// It starts with the first request and answers nothing rather than failing:
// what is wrong with the code is the run's to say.

export type { EditorPosition } from './editor-module.ts';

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

export interface GleamEditorOptions {
  /** The native gleam. */
  gleam: string;
  /** The folder of the server's project, which the service owns; beside `packages`. */
  folder: string;
  /** The package store. */
  packages: string;
  vendor: VendorLayout;
  /** For the log: why the editor knows less than it should. */
  onProblem: (message: string) => void;
}

const START_TIMEOUT_MS = 30_000;
const REQUEST_TIMEOUT_MS = 10_000;
/** A server that keeps dying is not started again until the packages change. */
const MAX_DEATHS = 5;
/** The server reads any broken project and then answers nothing: it is good once it knows the stdlib. */
const CHECK_MODULE = 'import gleam/list\n\npub fn main() {\n  list.x\n}\n';
const CHECK_POSITION: EditorPosition = { line: 3, character: 7 };
/** Of code that does not parse the server answers from the last that did; between two tabs that is this. */
const EMPTY_MODULE = 'pub fn main() {\n  Nil\n}\n';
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

/** A range of the module on the tab's lines; undefined when it touches a generated one. */
function rangeOf(value: unknown, module: EditorModule): EditorRange | undefined {
  if (!isObject(value)) return undefined;
  const [start, end] = [positionOf(value.start), positionOf(value.end)];
  if (!start || !end) return undefined;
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

/** A server and the text it has. */
interface Running {
  server: LanguageServer;
  uri: string;
  version: number;
  /** The tab whose text it has. */
  tab?: string;
}

export class GleamEditorService {
  readonly #options: GleamEditorOptions;
  /** The server, starting or there; null when it cannot be had. */
  #running: Promise<Running | null> | undefined;
  /** Settles once the servers stopped before are gone: the next one takes over their folder. */
  #gone: Promise<void> = Promise.resolve();
  #deaths = 0;

  constructor(options: GleamEditorOptions) {
    this.#options = options;
  }

  async complete(query: EditorQuery): Promise<EditorCompletion[]> {
    if (ENDS_IN_NEW_NAME.test(lineBefore(query))) return [];
    const answer = await this.#ask('textDocument/completion', query);
    if (!answer || !Array.isArray(answer.result)) return [];
    return answer.result
      .map((item) => completionOf(item, answer.module))
      .filter((completion) => completion !== undefined)
      .filter((completion) => (query.target === 'erlang' || !importsBeamModule(completion)) && !(answer.module.isScript && completion.label === TAB_MODULE));
  }

  /** The type and docs of the name at a place; null when there is none. */
  async hover(query: EditorQuery): Promise<EditorHover | null> {
    const answer = await this.#ask('textDocument/hover', query);
    return answer && hoverOf(answer.result, answer.module);
  }

  /** The function whose arguments are being typed at a place; null outside a call. */
  async signature(query: EditorQuery): Promise<EditorSignature | null> {
    // Right after a call the server still answers with it.
    if (lineBefore(query).endsWith(')')) return null;
    const answer = await this.#ask('textDocument/signatureHelp', query);
    return answer && signatureOf(answer.result);
  }

  /** The installed packages changed, or a change failed half way: the next request has them as they are now. */
  packagesChanged(): Promise<void> {
    return this.stop();
  }

  /** Ends the server; the next request starts one again. */
  stop(): Promise<void> {
    const running = this.#running;
    this.#running = undefined;
    this.#deaths = 0;
    if (running) this.#gone = running.then((there) => there?.server.stop());
    return this.#gone;
  }

  async #ask(method: string, { tab, source, position }: EditorQuery): Promise<{ result: unknown; module: EditorModule } | null> {
    this.#running ??= this.#start();
    const running = await this.#running;
    if (!running) return null;
    const module = editorModule(source, position);
    try {
      if (running.tab !== tab) {
        running.tab = tab;
        this.#askAbout(running, EMPTY_MODULE, method, { line: 0, character: 0 }, REQUEST_TIMEOUT_MS).catch(() => undefined);
      }
      const result = await this.#askAbout(running, module.text, method, { line: module.toModule(position.line), character: position.character }, REQUEST_TIMEOUT_MS);
      return { result, module };
    } catch {
      // The server ended: its end is logged where it is noticed (onEnd).
      return null;
    }
  }

  /** Text and question go out together, so no other tab's text comes between them. */
  #askAbout(running: Running, text: string, method: string, position: EditorPosition, timeoutMs: number): Promise<unknown> {
    const { server, uri } = running;
    running.version += 1;
    if (running.version === 1) server.notify('textDocument/didOpen', { textDocument: { uri, languageId: 'gleam', version: running.version, text } });
    else server.notify('textDocument/didChange', { textDocument: { uri, version: running.version }, contentChanges: [{ text }] });
    return server.request(method, { textDocument: { uri }, position }, timeoutMs);
  }

  /** A server with the installed packages, or with the vendored libraries alone when it cannot read those. */
  async #start(): Promise<Running | null> {
    await this.#gone;
    const { folder, packages, vendor, onProblem } = this.#options;
    const withPackages = hasPackages(packages);
    if (withPackages) {
      const started = await this.#startWith(() => writeStoreProject(folder, packages));
      if ('running' in started) return started.running;
      onProblem(`the Gleam editor goes without the installed packages: ${started.problem}`);
    }
    const started = await this.#startWith(() => writeVendoredProject(folder, vendor));
    if ('running' in started) return started.running;
    onProblem(`the Gleam editor has no completion: ${started.problem}`);
    return null;
  }

  async #startWith(writeProject: () => Promise<void>): Promise<{ running: Running } | { problem: string }> {
    const { folder, gleam } = this.#options;
    let server: LanguageServer | undefined;
    let isReady = false;
    try {
      await writeProject();
      const started = new LanguageServer({ gleam, root: folder, onEnd: (reason) => isReady && this.#died(started, reason) });
      server = started;
      await server.request('initialize', { processId: process.pid, rootUri: pathToFileURL(folder).href, capabilities: { textDocument: { completion: { completionItem: { documentationFormat: ['markdown'] } } } } }, START_TIMEOUT_MS);
      server.notify('initialized', {});
      const running: Running = { server, uri: pathToFileURL(path.join(folder, EDITOR_MODULE_FILE)).href, version: 0 };
      const known = await this.#askAbout(running, CHECK_MODULE, 'textDocument/completion', CHECK_POSITION, START_TIMEOUT_MS);
      if (Array.isArray(known) && known.length > 0) {
        isReady = true;
        return { running };
      }
      await server.stop();
      return { problem: server.lastError ?? 'the language server does not know the stdlib' };
    } catch (error) {
      await server?.stop();
      return { problem: error instanceof Error ? error.message : String(error) };
    }
  }

  /** A server that worked is gone: the next request starts another, unless they keep dying. */
  #died(server: LanguageServer, reason: string): void {
    this.#options.onProblem(reason);
    this.#deaths += 1;
    const running = this.#running;
    void running?.then((there) => {
      if (there?.server !== server || this.#running !== running) return;
      this.#running = this.#deaths < MAX_DEATHS ? undefined : Promise.resolve(null);
    });
  }
}
