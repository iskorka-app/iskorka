import { useEffect, useRef } from 'react';

import type { RunError } from '../engine/use-runner.ts';
import { monaco } from './monaco.ts';

const RUN_MARKER_OWNER = 'iskorka-run';

// Underlines the line a runtime error belongs to. In a JS tab syntax errors
// are already underlined by the TypeScript worker, so they get no second
// marker; an Elixir tab has no such worker, and gets them from the run.
// Markers are set only when they change: setting them again after every run
// made Monaco close an open hover the moment a run ended.
export function useRunErrorMarker(editor: monaco.editor.IStandaloneCodeEditor | null, error: RunError | null, underlineSyntax = false): void {
  const shownRef = useRef<{ model: monaco.editor.ITextModel; key: string } | null>(null);

  useEffect(() => {
    const model = editor?.getModel();
    if (!model) return;
    const line = error?.kind === 'runtime' || (underlineSyntax && error?.kind === 'syntax') ? error.line : undefined;
    const markers: monaco.editor.IMarkerData[] =
      error && line !== undefined && line <= model.getLineCount()
        ? [
            {
              severity: monaco.MarkerSeverity.Error,
              message: `${error.name}: ${error.message}`,
              startLineNumber: line,
              startColumn: model.getLineFirstNonWhitespaceColumn(line) || 1,
              endLineNumber: line,
              endColumn: model.getLineMaxColumn(line),
            },
          ]
        : [];
    const key = JSON.stringify(markers);
    if (shownRef.current?.model === model && shownRef.current.key === key) return;
    shownRef.current = { model, key };
    monaco.editor.setModelMarkers(model, RUN_MARKER_OWNER, markers);
  }, [editor, error, underlineSyntax]);
}
