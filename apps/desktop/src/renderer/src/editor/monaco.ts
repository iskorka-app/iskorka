import * as monaco from 'monaco-editor';

import { isJsEnvironment } from '../../../shared/drafts.ts';
import { registerGleam } from './gleam-language.ts';
import type { Environment } from '../../../shared/drafts.ts';
import EditorWorker from 'monaco-editor/editor/editor.worker.js?worker';
import TypeScriptWorker from 'monaco-editor/languages/features/typescript/ts.worker.js?worker';

const TYPESCRIPT_WORKER_LABELS = new Set(['typescript', 'javascript']);

self.MonacoEnvironment = {
  getWorker: (_workerId: string, label: string) =>
    TYPESCRIPT_WORKER_LABELS.has(label) ? new TypeScriptWorker() : new EditorWorker(),
};

// Monaco knows no Gleam: its tokenizer and brackets are ours.
registerGleam(monaco);

// The two languages of the JS engine, JSX in both, so code that gains JSX
// never needs another language: a TypeScript tab is a .tsx model, a JavaScript
// file tab a .jsx one. They share the options and the typings; JavaScript is
// not type-checked.
const LANGUAGE_DEFAULTS = [monaco.typescript.typescriptDefaults, monaco.typescript.javascriptDefaults];

const COMPILER_OPTIONS = {
  target: monaco.typescript.ScriptTarget.ESNext,
  module: monaco.typescript.ModuleKind.ESNext,
  moduleResolution: monaco.typescript.ModuleResolutionKind.NodeJs,
  jsx: monaco.typescript.JsxEmit.ReactJSX,
  // The globals of the shown draft's environment come as extra libs below
  // (DOM, Node or both); changing lib would restart the TypeScript worker.
  lib: ['esnext'],
  allowNonTsExtensions: true,
  strict: true,
  // Node and esbuild hand a CommonJS package's module.exports to a default
  // import; typings that say `export =` (ms, @types/express) must read the same.
  esModuleInterop: true,
  // Every draft runs as its own ES module; without this, TypeScript treats
  // drafts without imports as one global script and `const a` in two tabs
  // becomes a redeclaration error. 3 = ModuleDetectionKind.Force, which
  // Monaco's typings do not list.
  moduleDetection: 3,
} as monaco.typescript.CompilerOptions;
monaco.typescript.typescriptDefaults.setCompilerOptions(COMPILER_OPTIONS);
monaco.typescript.javascriptDefaults.setCompilerOptions({ ...COMPILER_OPTIONS, allowJs: true, checkJs: false });

// Packages come from the package store at run time, but the editor has no
// typings for them yet: "Cannot find module" would underline every import.
// Until React's typings load, JSX would be underlined for lacking them too.
const CANNOT_FIND_MODULE = 2307;
const JSX_RUNTIME_MISSING = 2875;
const JSX_IMPLICITLY_ANY = 7026;
// Only the shown draft is checked: hidden drafts need no diagnostics, and with
// Node's typings each check costs the TypeScript worker a few MiB.
for (const defaults of LANGUAGE_DEFAULTS) {
  defaults.setDiagnosticsOptions({
    onlyVisible: true,
    diagnosticCodesToIgnore: [CANNOT_FIND_MODULE, JSX_RUNTIME_MISSING, JSX_IMPLICITLY_ANY],
  });
}

// Prettier formats the code (editor/prettier.ts). TypeScript's
// own formatter would compete with it for Format Document, and Monaco picks
// one without asking.
for (const defaults of LANGUAGE_DEFAULTS) {
  defaults.setModeConfiguration({ ...defaults.modeConfiguration, documentRangeFormattingEdits: false, onTypeFormattingEdits: false });
}

/** Typings for both languages; each language has its own worker, which loads them once a model of it is open. */
export function addTypings(files: Record<string, string>): monaco.IDisposable[] {
  return Object.entries(files).flatMap(([path, content]) => LANGUAGE_DEFAULTS.map((defaults) => defaults.addExtraLib(content, path)));
}

// The worker serves TypeScript's own lib files, so a reference is enough.
const DOM_TYPINGS = { 'file:///environment/dom.d.ts': ['dom', 'dom.iterable', 'dom.asynciterable'].map((lib) => `/// <reference lib="${lib}" />`).join('\n') };

const shownGlobals = { dom: false, node: true };
let domTypings: monaco.IDisposable[] = [];
let nodeTypings: monaco.IDisposable[] = [];
let nodeFiles: Record<string, string> | undefined;

function removeTypings(typings: monaco.IDisposable[]): [] {
  for (const typing of typings) typing.dispose();
  return [];
}

function applyGlobals(): void {
  if (shownGlobals.dom && domTypings.length === 0) domTypings = addTypings(DOM_TYPINGS);
  if (!shownGlobals.dom) domTypings = removeTypings(domTypings);
  if (shownGlobals.node && nodeFiles && nodeTypings.length === 0) nodeTypings = addTypings(nodeFiles);
  if (!shownGlobals.node) nodeTypings = removeTypings(nodeTypings);
}

/**
 * Gives the editor the globals of the shown draft's environment: the DOM in
 * Browser, Node's API in Node, both in Browser + Node. Each change sends every
 * extra lib to the worker again, so only a change of environment calls this.
 */
export function showGlobalsOf(environment: Environment): void {
  // An Elixir or Gleam tab has no TypeScript: the JS globals stay, and the worker is not restarted for it.
  if (!isJsEnvironment(environment)) return;
  shownGlobals.dom = environment !== 'node';
  shownGlobals.node = environment !== 'browser';
  applyGlobals();
}

// Node's typings for the tab code, loaded after the editor starts: a few
// megabytes the first paint does not need. A type error never blocks a run;
// the engine strips types without checking them.
void import('virtual:editor-types/node').then(
  ({ default: files }) => {
    nodeFiles = files;
    applyGlobals();
  },
  (error: unknown) => console.error('cannot load Node typings', error),
);

// A closing tag, a self-closing tag or an import of react: enough to tell JSX
// from a generic like <T> without parsing.
const MENTIONS_JSX = /<\/|\/>|from\s+['"]react/;
let reactTypings: Promise<void> | undefined;

/** Loads React's typings the first time a draft shows JSX; they cost the TypeScript worker about 50 MiB. */
export function loadTypingsFor(code: string): void {
  if (reactTypings || !MENTIONS_JSX.test(code)) return;
  reactTypings = import('virtual:editor-types/react').then(
    ({ default: files }) => {
      addTypings(files);
    },
    (error: unknown) => console.error('cannot load React typings', error),
  );
}

export { monaco };
