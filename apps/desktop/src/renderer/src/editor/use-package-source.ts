import { useCallback, useEffect, useRef, useState } from 'react';

import type { monaco } from './monaco.ts';
import { onPackageSourceOpened } from './package-sources.ts';
import type { PackageSourcePlace } from './package-sources.ts';

/** A place the user went to, and how it looked when they went on from it. */
export interface PackageSourceStep extends PackageSourcePlace {
  viewState?: monaco.editor.ICodeEditorViewState | null;
}

export interface PackageSourceNavigation {
  /** What is shown over the code; null for the code itself. */
  step: PackageSourceStep | null;
  /** Whether the step before is the tab's code. */
  isFirst: boolean;
  /** The editor that shows the step. */
  setViewer: (viewer: monaco.editor.IStandaloneCodeEditor | null) => void;
  back: () => void;
  close: () => void;
}

/**
 * The sources of packages opened from the tab's code, one step after another.
 * They give way to the code as soon as it has the focus: whatever puts the
 * cursor there (a click on an output line, a snippet, another tab) means it.
 */
export function usePackageSource(editor: monaco.editor.IStandaloneCodeEditor | null, activeId: string | null): PackageSourceNavigation {
  const [steps, setSteps] = useState<readonly PackageSourceStep[]>([]);
  const viewerRef = useRef<monaco.editor.IStandaloneCodeEditor | null>(null);
  const setViewer = useCallback((viewer: monaco.editor.IStandaloneCodeEditor | null) => {
    viewerRef.current = viewer;
  }, []);

  useEffect(() => {
    const opened = onPackageSourceOpened((place) => {
      const viewState = viewerRef.current?.saveViewState() ?? null;
      setSteps((before) => {
        const from = before.at(-1);
        return from ? [...before.slice(0, -1), { ...from, viewState }, place] : [place];
      });
    });
    return () => opened.dispose();
  }, []);

  useEffect(() => {
    const focused = editor?.onDidFocusEditorText(() => setSteps([]));
    return () => focused?.dispose();
  }, [editor]);
  // In a window without the focus the code of the next tab does not get it either.
  useEffect(() => setSteps([]), [activeId]);

  const close = useCallback(() => {
    setSteps([]);
    editor?.focus();
  }, [editor]);
  const isFirst = steps.length <= 1;
  const back = useCallback(() => {
    if (isFirst) close();
    else setSteps((before) => before.slice(0, -1));
  }, [close, isFirst]);
  return { step: steps.at(-1) ?? null, isFirst, setViewer, back, close };
}
