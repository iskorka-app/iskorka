import { useEffect, useRef } from 'react';

import type { DroppedCount, Entry } from '@iskorka/engine-protocol';

import { monaco } from '../editor/monaco.ts';
import type { RunError } from '../engine/use-runner.ts';
import { ENTRY_SEPARATOR, droppedText } from './entries.ts';
import { formatEntry } from './format-value.ts';
import type { Notation } from './format-value.ts';
import type { Staleness } from './stale-output.ts';

/** Without word wrap, inline text is cut here so a big value does not stretch the line far to the right. */
export const INLINE_VALUE_MAX_CHARS = 150;
const INLINE_GAP = '  ';

function truncate(text: string): string {
  return text.length > INLINE_VALUE_MAX_CHARS ? `${text.slice(0, INLINE_VALUE_MAX_CHARS - 1)}…` : text;
}

/** With word wrap the value wraps along with its line of code, whole. */
function afterLine(model: monaco.editor.ITextModel, line: number, text: string, className: string, wrap: boolean): monaco.editor.IModelDeltaDecoration {
  // Monaco draws `after` text only for a non-empty range; it goes after the range end.
  return {
    range: new monaco.Range(line, 1, line, model.getLineMaxColumn(line)),
    options: { after: { content: `${INLINE_GAP}${wrap ? text : truncate(text)}`, inlineClassName: className } },
  };
}

interface InlineValuesInput {
  byLine: Map<number, Entry[]>;
  error: RunError | null;
  dropped: DroppedCount[];
  stale: Staleness;
  notation: Notation;
  wrap: boolean;
}

// Values as `after` decorations at the end of their lines (output mode
// inline or both). Pass a null editor to remove them.
export function useInlineValues(editor: monaco.editor.IStandaloneCodeEditor | null, { byLine, error, dropped, stale, notation, wrap }: InlineValuesInput): void {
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

  useEffect(() => {
    const model = editor?.getModel();
    const collection = collectionRef.current;
    if (!model || !collection) return;
    const lineCount = model.getLineCount();
    const droppedByLine = new Map(dropped.map((item) => [item.line, item.count]));
    const decorations: monaco.editor.IModelDeltaDecoration[] = [];
    for (const [line, entries] of byLine) {
      if (line > lineCount) continue;
      const count = droppedByLine.get(line);
      const text = entries.map((entry) => formatEntry(entry, notation)).join(ENTRY_SEPARATOR);
      decorations.push(afterLine(model, line, count ? `${text}${ENTRY_SEPARATOR}${droppedText(count)}` : text, stale.lines.has(line) ? 'inline-value inline-value-stale' : 'inline-value', wrap));
    }
    const errorLine = error?.line;
    if (error && errorLine !== undefined && errorLine <= lineCount) {
      decorations.push(afterLine(model, errorLine, `${error.name}: ${error.message}`, stale.error ? 'inline-value inline-error inline-value-stale' : 'inline-value inline-error', wrap));
    }
    collection.set(decorations);
  }, [editor, byLine, error, dropped, stale, notation, wrap]);
}
