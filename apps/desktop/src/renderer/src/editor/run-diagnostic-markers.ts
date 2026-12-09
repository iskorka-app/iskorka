import { useEffect, useRef } from 'react';

import type { Diagnostic } from '@iskorka/engine-protocol';

import { monaco } from './monaco.ts';

const DIAGNOSTICS_OWNER = 'iskorka-diagnostics';

const SEVERITIES: Readonly<Record<NonNullable<Diagnostic['severity']>, monaco.MarkerSeverity>> = {
  error: monaco.MarkerSeverity.Error,
  warning: monaco.MarkerSeverity.Warning,
  hint: monaco.MarkerSeverity.Hint,
};

/** The word at the diagnostic's column, or the line from its first character. */
function range(model: monaco.editor.ITextModel, { line, column }: Diagnostic): monaco.IRange {
  const lineColumn = column === undefined ? null : column + 1;
  const word = lineColumn === null ? null : model.getWordAtPosition({ lineNumber: line, column: lineColumn });
  if (word) return { startLineNumber: line, startColumn: word.startColumn, endLineNumber: line, endColumn: word.endColumn };
  return { startLineNumber: line, startColumn: model.getLineFirstNonWhitespaceColumn(line) || 1, endLineNumber: line, endColumn: model.getLineMaxColumn(line) };
}

// What the engine says about lines of the code:
// in an Elixir tab, the compiler's warnings are the only checks the editor
// has, so they are underlined by their severity. Set only when they change,
// as the run error marker is, so a run does not close an open hover.
export function useRunDiagnosticMarkers(editor: monaco.editor.IStandaloneCodeEditor | null, diagnostics: readonly Diagnostic[], compiler: string): void {
  const shownRef = useRef<{ model: monaco.editor.ITextModel; key: string } | null>(null);
  useEffect(() => {
    const model = editor?.getModel();
    if (!model) return;
    const markers = diagnostics
      .filter((diagnostic) => diagnostic.line >= 1 && diagnostic.line <= model.getLineCount())
      .map(
        (diagnostic): monaco.editor.IMarkerData => ({
          severity: SEVERITIES[diagnostic.severity ?? 'warning'],
          message: diagnostic.message,
          source: diagnostic.source === 'compiler' ? compiler : undefined,
          ...range(model, diagnostic),
        }),
      );
    const key = JSON.stringify(markers);
    if (shownRef.current?.model === model && shownRef.current.key === key) return;
    shownRef.current = { model, key };
    monaco.editor.setModelMarkers(model, DIAGNOSTICS_OWNER, markers);
  }, [editor, diagnostics]);
}
