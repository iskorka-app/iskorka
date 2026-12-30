import { ArrowLeft, X } from 'lucide-react';
import { useEffect, useRef } from 'react';

import { editorOptions } from './code-font.ts';
import type { EditorAppearance } from './code-font.ts';
import { HOVER_OPTIONS } from './hover-options.ts';
import { monaco } from './monaco.ts';
import { packageSourceOf } from './package-sources.ts';
import type { PackageSourceStep } from './use-package-source.ts';

interface PackageSourceViewerProps {
  step: PackageSourceStep;
  /** Whether Back leads to the tab's code. */
  isFirst: boolean;
  appearance: EditorAppearance;
  onEditorReady: (editor: monaco.editor.IStandaloneCodeEditor | null) => void;
  onBack: () => void;
  onClose: () => void;
}

const { KeyCode, KeyMod } = monaco;
const IS_MAC = window.iskorka.platform === 'darwin';
/** The key that goes back in VS Code. */
const BACK_KEY = IS_MAC ? { chord: KeyMod.WinCtrl | KeyCode.Minus, label: '⌃-' } : { chord: KeyMod.Alt | KeyCode.LeftArrow, label: 'Alt+Left' };
/** Esc first closes what is open over the code, or drops the selection. */
const NOTHING_TO_DISMISS = '!findWidgetVisible && !referenceSearchVisible && !editorHasSelection && !editorHoverVisible';

// The source of a package's module, over the code of the tab it was opened
// from. An editor of its own: the tab's draws the values, errors and
// logpoints of the tab's code, whatever text it shows.
export function PackageSourceViewer({ step, isFirst, appearance, onEditorReady, onBack, onClose }: PackageSourceViewerProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const editorRef = useRef<monaco.editor.IStandaloneCodeEditor | null>(null);
  const latest = useRef({ appearance, onBack, onClose });
  latest.current = { appearance, onBack, onClose };

  useEffect(() => {
    if (!containerRef.current) return undefined;
    const editor = monaco.editor.create(containerRef.current, {
      model: null,
      readOnly: true,
      automaticLayout: true,
      minimap: { enabled: false },
      ...editorOptions(latest.current.appearance),
      scrollBeyondLastLine: false,
      bracketPairColorization: { enabled: false },
      overviewRulerLanes: 0,
      overviewRulerBorder: false,
      hideCursorInOverviewRuler: true,
      hover: HOVER_OPTIONS,
      // As in a Gleam tab (CodeEditor.tsx): there are no references to list.
      gotoLocation: { alternativeDefinitionCommand: '' },
      // No logpoints here, but the code starts where the tab's does.
      glyphMargin: true,
      // Made of the indentation alone, it shows the last line of a long signature: `) -> List(b) {`.
      stickyScroll: { enabled: false },
    });
    editorRef.current = editor;
    editor.addAction({ id: 'iskorka.closePackageSource', label: 'Back to Your Code', keybindings: [KeyCode.Escape], keybindingContext: NOTHING_TO_DISMISS, run: () => latest.current.onClose() });
    editor.addAction({ id: 'iskorka.packageSourceBack', label: 'Go Back', keybindings: [BACK_KEY.chord], run: () => latest.current.onBack() });
    onEditorReady(editor);
    return () => {
      onEditorReady(null);
      editorRef.current = null;
      editor.dispose();
    };
  }, [onEditorReady]);

  useEffect(() => {
    const editor = editorRef.current;
    if (!editor) return;
    editor.setModel(step.model);
    if (step.viewState) editor.restoreViewState(step.viewState);
    else {
      editor.setPosition(step.position);
      editor.revealLineInCenter(step.position.lineNumber, monaco.editor.ScrollType.Immediate);
    }
    editor.focus();
  }, [step]);

  const { codeFont, fontSize, fontLigatures, lineNumbers, highlightActiveLine, wordWrap } = appearance;
  useEffect(() => {
    editorRef.current?.updateOptions(editorOptions({ codeFont, fontSize, fontLigatures, lineNumbers, highlightActiveLine, wordWrap }));
  }, [codeFont, fontSize, fontLigatures, lineNumbers, highlightActiveLine, wordWrap]);

  const source = packageSourceOf(step.model.uri);
  return (
    <section className="package-source" aria-label={`Source of ${source?.module ?? 'a package'}`} data-testid="package-source">
      <header className="package-source-bar">
        <button type="button" className="panel-icon-button" aria-label={isFirst ? 'Back to your code' : 'Back'} title={`Back (${BACK_KEY.label})`} data-testid="package-source-back" onClick={onBack}>
          <ArrowLeft size={14} />
        </button>
        <span className="package-source-module" data-testid="package-source-module">
          {source?.module}
        </span>
        <span className="package-source-package" data-testid="package-source-package">
          {[source?.package, source?.version].filter(Boolean).join(' ')}
        </span>
        <span className="package-source-read-only">Read only</span>
        <button type="button" className="panel-icon-button" aria-label="Close the source" title="Back to your code (Esc)" data-testid="package-source-close" onClick={onClose}>
          <X size={14} />
        </button>
      </header>
      <div className="package-source-code" ref={containerRef} data-testid="package-source-code" />
    </section>
  );
}
