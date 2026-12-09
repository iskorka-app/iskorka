import { useCallback, useEffect, useRef } from 'react';

import { monaco } from './monaco.ts';

/** What an output entry can do with its line in the editor. */
export interface LineActions {
  /** Highlights the line while one of its entries is hovered; null removes the highlight. */
  highlightLine: (line: number | null) => void;
  /** Puts the cursor at the end of the line and scrolls it into view. */
  goToLine: (line: number) => void;
}

export function useLineActions(editor: monaco.editor.IStandaloneCodeEditor | null): LineActions {
  const collectionRef = useRef<monaco.editor.IEditorDecorationsCollection | null>(null);

  useEffect(() => {
    if (!editor) return undefined;
    const collection = editor.createDecorationsCollection();
    collectionRef.current = collection;
    return () => {
      collection.clear();
      collectionRef.current = null;
    };
  }, [editor]);

  const highlightLine = useCallback(
    (line: number | null) => {
      const model = editor?.getModel();
      const collection = collectionRef.current;
      if (!collection) return;
      if (line === null || !model || line > model.getLineCount()) {
        collection.clear();
        return;
      }
      collection.set([{ range: new monaco.Range(line, 1, line, model.getLineMaxColumn(line)), options: { isWholeLine: true, className: 'output-hover-line' } }]);
    },
    [editor],
  );

  const goToLine = useCallback(
    (line: number) => {
      const model = editor?.getModel();
      if (!editor || !model || line > model.getLineCount()) return;
      editor.setPosition({ lineNumber: line, column: model.getLineMaxColumn(line) });
      editor.revealLineInCenterIfOutsideViewport(line);
      editor.focus();
    },
    [editor],
  );

  return { highlightLine, goToLine };
}
