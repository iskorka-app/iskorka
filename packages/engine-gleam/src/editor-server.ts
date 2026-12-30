import path from 'node:path';
import { pathToFileURL } from 'node:url';

import type { CompileTarget } from './compiler.ts';
import type { EditorPosition } from './editor-module.ts';
import { EDITOR_MODULE_FILE, hasPackages, writeStoreProject, writeVendoredProject } from './editor-project.ts';
import { LanguageServer } from './language-server.ts';
import type { VendorLayout } from './vendor.ts';

// The language server of the app's gleam for the tabs of one target, with its
// project. Every request carries the whole text it is about as the one module
// `main`, so nothing of another tab stays in it. It starts with the first
// request and answers nothing rather than failing: what is wrong with the
// code is the run's to say.

export interface EditorServerOptions {
  /** The native gleam. */
  gleam: string;
  /** The folder of the server's project, which it owns; beside `packages`. */
  folder: string;
  /** The package store. */
  packages: string;
  /** What the project compiles for: a function only the other target has gets no type of its own. */
  target: CompileTarget;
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

/** A server and the text it has. */
interface Running {
  server: LanguageServer;
  uri: string;
  version: number;
  /** The tab whose text it has. */
  tab?: string;
}

export class EditorServer {
  readonly #options: EditorServerOptions;
  /** The server, starting or there; null when it cannot be had. */
  #running: Promise<Running | null> | undefined;
  /** Settles once the servers stopped before are gone: the next one takes over their folder. */
  #gone: Promise<void> = Promise.resolve();
  #deaths = 0;

  constructor(options: EditorServerOptions) {
    this.#options = options;
  }

  /** The file the server takes the asked text for. */
  get moduleFile(): string {
    return path.join(this.#options.folder, EDITOR_MODULE_FILE);
  }

  /** What the server answers about a place in `text`, the code of `tab`; null when there is no server. */
  async ask(method: string, tab: string, text: string, position: EditorPosition): Promise<unknown> {
    this.#running ??= this.#start();
    const running = await this.#running;
    if (!running) return null;
    try {
      if (running.tab !== tab) {
        running.tab = tab;
        this.#askAbout(running, EMPTY_MODULE, method, { line: 0, character: 0 }, REQUEST_TIMEOUT_MS).catch(() => undefined);
      }
      return await this.#askAbout(running, text, method, position, REQUEST_TIMEOUT_MS);
    } catch {
      // The server ended: its end is logged where it is noticed (onEnd).
      return null;
    }
  }

  /** Ends the server; the next request starts one again. */
  stop(): Promise<void> {
    const running = this.#running;
    this.#running = undefined;
    this.#deaths = 0;
    if (running) this.#gone = running.then((there) => there?.server.stop());
    return this.#gone;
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
    const { folder, packages, target, vendor, onProblem } = this.#options;
    const withPackages = hasPackages(packages);
    if (withPackages) {
      const started = await this.#startWith(() => writeStoreProject(folder, packages, target));
      if ('running' in started) return started.running;
      onProblem(`the Gleam editor goes without the installed packages: ${started.problem}`);
    }
    const started = await this.#startWith(() => writeVendoredProject(folder, vendor, target));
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
      const running: Running = { server, uri: pathToFileURL(this.moduleFile).href, version: 0 };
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
