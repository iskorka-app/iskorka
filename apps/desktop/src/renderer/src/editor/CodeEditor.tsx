import { useCallback, useEffect, useImperativeHandle, useRef } from 'react';
import type { Ref } from 'react';

import { environmentOf, languageOf, normalizeLogpoints } from '../../../shared/drafts.ts';
import type { Language, StoredDraft } from '../../../shared/drafts.ts';
import { editorOptions, remeasureWhenBundledFontLoads } from './code-font.ts';
import type { EditorAppearance } from './code-font.ts';
import { loadTypingsFor, monaco, showGlobalsOf } from './monaco.ts';
import { trackPackageTypings } from './package-typings.ts';
import type { PackageTypingsTracker } from './package-typings.ts';

// Type hovers open after Monaco's usual 300 ms: a longer wait made every
// lookup feel sluggish. Below the word, as Monaco puts them in this version,
// they kept landing under a pointer that read downward; above the line they
// stay out of its way. Leaving a hover, Monaco waits its hiding delay before
// it reacts to the next word (300 ms by default); 100 ms is still enough to
// reach the hover just above, and the next hover comes sooner. The system
// cursor flicker on macOS 26 is a separate Electron bug (#54817), worked
// around by the arrow-only cursor (main/arrow-cursor.ts).
const HOVER_DELAY_MS = 300;
const HOVER_HIDING_DELAY_MS = 100;

/** Logpoint commands of the application menu, applied to the active draft. */
export interface CodeEditorControls {
  toggleLogpointAtCursor: () => void;
  clearLogpoints: () => void;
  /**
   * Puts code read from disk into a tab as one edit, so Undo
   * brings the old text back. Logpoints stay on lines whose text did not change.
   */
  replaceCode: (draftId: string, code: string) => void;
  /**
   * Formats a draft's code with Prettier and answers the code
   * then, formatted or not; null for a draft without a model. One edit, so
   * Undo brings the old code back.
   */
  format: (draftId: string) => Promise<string | null>;
}

interface CodeEditorProps {
  drafts: StoredDraft[];
  activeId: string | null;
  onChange: (draftId: string, code: string) => void;
  /** Logpoints were toggled, or edits moved or merged them. */
  onLogpointsChange: (draftId: string, lines: number[]) => void;
  onEditorReady: (editor: monaco.editor.IStandaloneCodeEditor | null) => void;
  controlsRef: Ref<CodeEditorControls>;
  /** Font, size and the rest of the Appearance settings; applied without recreating the editor. */
  appearance: EditorAppearance;
  /** Prettier's output for a draft's code, or null when it was not formatted (the app told the user why). */
  formatCode: (draftId: string, code: string) => Promise<string | null>;
}

interface DraftModel {
  model: monaco.editor.ITextModel;
  /** The draft's language when the model was made; a model's language goes with its file name. */
  language: Language;
  viewState: monaco.editor.ICodeEditorViewState | null;
  /** Decorations that carry the logpoints; Monaco moves them with edits above. */
  logpointIds: string[];
  /** Lines last reported to the app, to report only real changes. */
  logpointLines: number[];
  packageTypings: PackageTypingsTracker;
  /** The working folder its package typings were looked up for. */
  workingDirectory: string | null;
}

const LOGPOINT_DECORATION: monaco.editor.IModelDecorationOptions = {
  glyphMarginClassName: 'logpoint-glyph',
  glyphMarginHoverMessage: { value: 'Logpoint: shows this line on every pass (a click here removes it)' },
  stickiness: monaco.editor.TrackedRangeStickiness.NeverGrowsWhenTypingAtEdges,
};

function currentLogpoints(entry: DraftModel): number[] {
  return normalizeLogpoints(entry.logpointIds.map((id) => entry.model.getDecorationRange(id)?.startLineNumber ?? 0));
}

function placeLogpoints(entry: DraftModel, lines: number[]): void {
  const decorations = lines.map((line) => ({ range: new monaco.Range(line, 1, line, 1), options: LOGPOINT_DECORATION }));
  entry.logpointIds = entry.model.deltaDecorations(entry.logpointIds, decorations);
  entry.logpointLines = lines;
}

const sameLines = (a: readonly number[], b: readonly number[]): boolean => a.length === b.length && a.every((line, index) => line === b[index]);

// JSX in both JS languages, so .tsx and .jsx; Elixir is .exs, Gleam .gleam.
const MODEL_EXTENSIONS: Readonly<Record<Language, string>> = { typescript: 'tsx', javascript: 'jsx', elixir: 'exs', gleam: 'gleam' };
const modelUri = (draftId: string, language: Language) => monaco.Uri.parse(`file:///drafts/${draftId}.${MODEL_EXTENSIONS[language]}`);
/** The draft a model shows, from the URI `modelUri` gave it. */
export const draftIdOfModel = (model: monaco.editor.ITextModel): string => model.uri.path.replace(/^\/drafts\//, '').replace(/\.[a-z]+$/, '');

/** Elixir and Gleam models need none of the JS typings: no React types to load, no package imports to look up. */
const NO_PACKAGE_TYPINGS: PackageTypingsTracker = { refresh: () => undefined, dispose: () => undefined };

const FORMAT_DOCUMENT_ACTION = 'editor.action.formatDocument';

// One editor, one model per open draft: switching tabs swaps the model and
// keeps each draft's undo history, cursor and scroll position.
export function CodeEditor({ drafts, activeId, onChange, onLogpointsChange, onEditorReady, controlsRef, appearance, formatCode }: CodeEditorProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const appearanceRef = useRef(appearance);
  appearanceRef.current = appearance;
  const editorRef = useRef<monaco.editor.IStandaloneCodeEditor | null>(null);
  const modelsRef = useRef(new Map<string, DraftModel>());
  const shownIdRef = useRef<string | null>(null);
  const onChangeRef = useRef(onChange);
  const onLogpointsChangeRef = useRef(onLogpointsChange);
  const onEditorReadyRef = useRef(onEditorReady);
  const formatCodeRef = useRef(formatCode);
  formatCodeRef.current = formatCode;
  onChangeRef.current = onChange;
  onLogpointsChangeRef.current = onLogpointsChange;
  onEditorReadyRef.current = onEditorReady;

  const setLogpoints = useCallback((draftId: string, lines: number[]) => {
    const entry = modelsRef.current.get(draftId);
    if (!entry) return;
    placeLogpoints(entry, lines);
    onLogpointsChangeRef.current(draftId, lines);
  }, []);

  const toggleLogpoint = useCallback(
    (line: number) => {
      const draftId = shownIdRef.current;
      const entry = draftId ? modelsRef.current.get(draftId) : undefined;
      if (!draftId || !entry) return;
      const lines = currentLogpoints(entry);
      setLogpoints(draftId, lines.includes(line) ? lines.filter((existing) => existing !== line) : normalizeLogpoints([...lines, line]));
    },
    [setLogpoints],
  );

  const replaceCode = useCallback(
    (draftId: string, code: string) => {
      const entry = modelsRef.current.get(draftId);
      if (!entry || entry.model.getValue() === code) return;
      const { model } = entry;
      const before = currentLogpoints(entry).map((line) => [line, model.getLineContent(line)] as const);
      model.pushEditOperations([], [{ range: model.getFullModelRange(), text: code }], () => null);
      const kept = before.filter(([line, text]) => line <= model.getLineCount() && model.getLineContent(line) === text).map(([line]) => line);
      setLogpoints(draftId, kept);
    },
    [setLogpoints],
  );

  useImperativeHandle(
    controlsRef,
    () => ({
      toggleLogpointAtCursor: () => {
        const line = editorRef.current?.getPosition()?.lineNumber;
        if (line) toggleLogpoint(line);
      },
      clearLogpoints: () => {
        if (shownIdRef.current) setLogpoints(shownIdRef.current, []);
      },
      replaceCode,
      format: async (draftId) => {
        const entry = modelsRef.current.get(draftId);
        if (!entry) return null;
        const editor = editorRef.current;
        // The shown draft goes through Format Document: Monaco applies the
        // fewest edits, so the cursor and the logpoints keep their places.
        if (editor && shownIdRef.current === draftId) await editor.getAction(FORMAT_DOCUMENT_ACTION)?.run();
        else {
          const code = entry.model.getValue();
          const formatted = await formatCodeRef.current(draftId, code);
          if (formatted !== null && entry.model.getValue() === code) replaceCode(draftId, formatted);
        }
        return entry.model.isDisposed() ? null : entry.model.getValue();
      },
    }),
    [replaceCode, setLogpoints, toggleLogpoint],
  );

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return undefined;
    const editor = monaco.editor.create(container, {
      model: null,
      automaticLayout: true,
      minimap: { enabled: false },
      ...editorOptions(appearanceRef.current),
      scrollBeyondLastLine: false,
      // Enter starts a new line when the list has only what is typed already.
      acceptSuggestionOnEnter: 'smart',
      glyphMargin: true,
      // The theme colours the code; Monaco's own bracket colours and the
      // overview ruler beside the scroll bar only add noise to a scratchpad.
      bracketPairColorization: { enabled: false },
      overviewRulerLanes: 0,
      overviewRulerBorder: false,
      hideCursorInOverviewRuler: true,
      hover: { delay: HOVER_DELAY_MS, hidingDelay: HOVER_HIDING_DELAY_MS, above: true },
    });
    editorRef.current = editor;
    // A click in the glyph margin toggles a logpoint, like a breakpoint in a debugger.
    editor.onMouseDown((event) => {
      const line = event.target.position?.lineNumber;
      if (event.target.type === monaco.editor.MouseTargetType.GUTTER_GLYPH_MARGIN && line) toggleLogpoint(line);
    });
    // Monaco takes typing through an EditContext, and a paste goes where the
    // document's selection is. A modal dialog takes the selection with it, and
    // focus comes back to the editor without it: put the selection back.
    editor.onDidFocusEditorText(() => {
      const focused = document.activeElement;
      const selection = document.getSelection();
      if (!focused || !selection || !container.contains(focused)) return;
      if (selection.anchorNode && container.contains(selection.anchorNode)) return;
      selection.collapse(focused, 0);
    });
    onEditorReadyRef.current(editor);
    const models = modelsRef.current;
    // Format Document (Edit menu, Shift+Alt+F, the context menu) formats JS tabs with Prettier and Gleam tabs with gleam format.
    const draftIdOf = (model: monaco.editor.ITextModel): string | undefined =>
      [...models].find(([, entry]) => entry.model === model)?.[0];
    const provideDocumentFormattingEdits: monaco.languages.DocumentFormattingEditProvider['provideDocumentFormattingEdits'] = async (model, _options, token) => {
      const draftId = draftIdOf(model);
      if (!draftId) return [];
      const formatted = await formatCodeRef.current(draftId, model.getValue());
      if (formatted === null || token.isCancellationRequested) return [];
      return [{ range: model.getFullModelRange(), text: formatted }];
    };
    const formatters = [
      monaco.languages.registerDocumentFormattingEditProvider(['typescript', 'javascript'], { displayName: 'Prettier', provideDocumentFormattingEdits }),
      monaco.languages.registerDocumentFormattingEditProvider('gleam', { displayName: 'gleam format', provideDocumentFormattingEdits }),
    ];
    return () => {
      for (const formatter of formatters) formatter.dispose();
      onEditorReadyRef.current(null);
      editor.dispose();
      for (const { model, packageTypings } of models.values()) {
        packageTypings.dispose();
        model.dispose();
      }
      models.clear();
      editorRef.current = null;
      shownIdRef.current = null;
    };
  }, [toggleLogpoint]);

  const { codeFont, fontSize, fontLigatures, lineNumbers, highlightActiveLine, wordWrap } = appearance;
  useEffect(() => {
    editorRef.current?.updateOptions(editorOptions({ codeFont, fontSize, fontLigatures, lineNumbers, highlightActiveLine, wordWrap }));
    if (codeFont === 'jetbrains-mono') void remeasureWhenBundledFontLoads();
  }, [codeFont, fontSize, fontLigatures, lineNumbers, highlightActiveLine, wordWrap]);

  // Models follow the open drafts: created from stored code, disposed on close.
  useEffect(() => {
    const models = modelsRef.current;
    const openIds = new Set(drafts.map((draft) => draft.id));
    const createEntry = (draft: StoredDraft, code: string, logpoints: readonly number[]): DraftModel => {
      const language = languageOf(draft);
      const model = monaco.editor.createModel(code, language, modelUri(draft.id, language));
      const jsTypings = language === 'typescript' || language === 'javascript';
      if (jsTypings) loadTypingsFor(code);
      const entry: DraftModel = {
        model,
        language,
        viewState: null,
        logpointIds: [],
        logpointLines: [],
        packageTypings: jsTypings ? trackPackageTypings(model, draft.id, () => entry.workingDirectory) : NO_PACKAGE_TYPINGS,
        workingDirectory: draft.workingDirectory ?? null,
      };
      placeLogpoints(entry, logpoints.filter((line) => line <= model.getLineCount()));
      model.onDidChangeContent(() => {
        const changed = model.getValue();
        onChangeRef.current(draft.id, changed);
        if (jsTypings) loadTypingsFor(changed);
        // Edits move logpoints along with their code, and deleting a line can merge two.
        const lines = currentLogpoints(entry);
        if (!sameLines(lines, entry.logpointLines)) setLogpoints(draft.id, lines);
      });
      return entry;
    };
    for (const draft of drafts) {
      const existing = models.get(draft.id);
      if (!existing) {
        models.set(draft.id, createEntry(draft, draft.code, draft.logpoints ?? []));
        continue;
      }
      if (existing.language === languageOf(draft)) continue;
      // Saved under another language's extension: a new model with the text, logpoints and view of the old one.
      const replacement = createEntry(draft, existing.model.getValue(), existing.logpointLines);
      const editor = editorRef.current;
      const shown = shownIdRef.current === draft.id && editor !== null;
      replacement.viewState = shown ? editor.saveViewState() : existing.viewState;
      if (shown) {
        editor.setModel(replacement.model);
        if (replacement.viewState) editor.restoreViewState(replacement.viewState);
      }
      existing.packageTypings.dispose();
      existing.model.dispose();
      models.set(draft.id, replacement);
    }
    for (const draft of drafts) {
      // Another working folder can hold other packages.
      const entry = models.get(draft.id);
      if (!entry || entry.workingDirectory === (draft.workingDirectory ?? null)) continue;
      entry.workingDirectory = draft.workingDirectory ?? null;
      entry.packageTypings.refresh();
    }
    for (const [id, { model, packageTypings }] of models) {
      if (openIds.has(id)) continue;
      packageTypings.dispose();
      model.dispose();
      models.delete(id);
    }
  }, [drafts, setLogpoints]);

  useEffect(() => {
    const editor = editorRef.current;
    if (!editor || !activeId || shownIdRef.current === activeId) return;
    const previous = shownIdRef.current ? modelsRef.current.get(shownIdRef.current) : undefined;
    if (previous) previous.viewState = editor.saveViewState();
    const next = modelsRef.current.get(activeId);
    if (!next) return;
    editor.setModel(next.model);
    if (next.viewState) editor.restoreViewState(next.viewState);
    shownIdRef.current = activeId;
    editor.focus();
  }, [activeId, drafts]);

  // The editor knows the globals of the shown draft's environment; the effect
  // runs only when that environment changes, not on every switch of tabs.
  const activeDraft = drafts.find((draft) => draft.id === activeId);
  const activeEnvironment = activeDraft ? environmentOf(activeDraft) : null;
  useEffect(() => {
    if (activeEnvironment) showGlobalsOf(activeEnvironment);
  }, [activeEnvironment]);

  return <div className="code-editor" ref={containerRef} data-testid="code-editor" />;
}
