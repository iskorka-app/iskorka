import type { EditorSource, GleamEditorRequest } from '../../../shared/gleam-editor.ts';
import { monaco } from './monaco.ts';

// The sources of Gleam packages that a definition led to, as models of their
// own kind of address: nothing meant for a tab's code takes them for one.
// They stay for the life of the window; there are few, and they are small.

const SCHEME = 'gleam-package';

export interface PackageSource extends Omit<EditorSource, 'text'> {
  /** The target of the tab it was opened from. */
  target: GleamEditorRequest['target'];
}

const sources = new Map<string, PackageSource>();

/** The package's source a model shows, by its address; undefined for a tab's. */
export const packageSourceOf = (uri: monaco.Uri): PackageSource | undefined => sources.get(uri.toString());

/** The model of a package's source, made when it is first asked for. */
export function packageSourceModel({ text, ...source }: EditorSource, target: PackageSource['target']): monaco.editor.ITextModel {
  const uri = monaco.Uri.from({ scheme: SCHEME, authority: target, path: `/${source.package}@${source.version ?? ''}/${source.module}.gleam` });
  sources.set(uri.toString(), { ...source, target });
  const existing = monaco.editor.getModel(uri);
  if (!existing) return monaco.editor.createModel(text, 'gleam', uri);
  // A package taken from a folder changes without a new version.
  if (existing.getValue() !== text) existing.setValue(text);
  return existing;
}

export interface PackageSourcePlace {
  model: monaco.editor.ITextModel;
  position: monaco.IPosition;
}

/** The editor under a peek for one inside it; any other editor itself. */
function editorUnderPeek(editor: monaco.editor.ICodeEditor): monaco.editor.ICodeEditor {
  const { getParentEditor } = editor as { getParentEditor?: () => monaco.editor.ICodeEditor };
  return getParentEditor?.call(editor) ?? editor;
}

/** Closes Peek Definition over the text of `editor`, which gets the focus. */
function closePeek(editor: monaco.editor.ICodeEditor): void {
  editor.getContribution<monaco.editor.IEditorContribution & { closeWidget?: () => void }>('editor.contrib.referencesController')?.closeWidget?.();
}

/** Calls `open` when an editor goes to a place in a package's source, and keeps those sources from being typed into anywhere. */
export function onPackageSourceOpened(open: (place: PackageSourcePlace) => void): monaco.IDisposable {
  const opener = monaco.editor.registerEditorOpener({
    openCodeEditor: (from, uri, place) => {
      const model = packageSourceOf(uri) && monaco.editor.getModel(uri);
      if (!model) return false;
      const position = !place ? { lineNumber: 1, column: 1 } : 'lineNumber' in place ? place : { lineNumber: place.startLineNumber, column: place.startColumn };
      // Later, as Monaco shows a peek again once it has gone somewhere from it, with the cursor at the source's line.
      const left = editorUnderPeek(from);
      const viewState = left.saveViewState();
      setTimeout(() => {
        closePeek(left);
        if (viewState) left.restoreViewState(viewState);
        open({ model, position });
      });
      return true;
    },
  });
  // Peek Definition shows the source in an editor of its own, which would let it be changed.
  const peeks = monaco.editor.onDidCreateEditor((editor) => {
    editor.onDidChangeModel(({ newModelUrl }) => {
      if (newModelUrl && packageSourceOf(newModelUrl)) editor.updateOptions({ readOnly: true });
    });
  });
  return {
    dispose: () => {
      opener.dispose();
      peeks.dispose();
    },
  };
}
