import { useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';

import type { DroppedCount, Entry } from '@iskorka/engine-protocol';

import type { LineActions } from '../editor/line-actions.ts';
import { monaco } from '../editor/monaco.ts';
import type { RunError } from '../engine/use-runner.ts';
import { droppedText, entryClassName } from './entries.ts';
import { EntryMenuContext } from './EntryMenu.tsx';
import { entryTokens, formatEntry } from './format-value.ts';
import type { Notation, ValueToken } from './format-value.ts';
import { errorText } from './run-error.ts';
import { isExpandableEntry } from './value-children.ts';
import { InspectEntryContext, InspectErrorContext } from './ValueInspector.tsx';
import { useValueNotation } from './value-notation.ts';
import { ValueText } from './ValueText.tsx';
import { isStale } from './stale-output.ts';
import type { Staleness } from './stale-output.ts';

/** Rows rendered above and below the visible ones, so fast scrolling shows no gaps. */
const OVERSCAN_ROWS = 10;
const FALLBACK_ROW_HEIGHT_PX = 19;

interface ChronologicalRow {
  line: number | null;
  text: string;
  /** The text in syntax colours; absent for notes and errors, which have one colour. */
  tokens?: readonly ValueToken[];
  className: string;
  /** Set when the row's value has children to open in the inspector. */
  entry?: Entry;
  /** Set on the row of the run's error, which opens whole in the inspector. */
  error?: RunError;
}

function toRows(entries: readonly Entry[], dropped: readonly DroppedCount[], error: RunError | null, notation: Notation): ChronologicalRow[] {
  const rows: ChronologicalRow[] = entries.map((entry) => ({
    line: entry.line,
    text: formatEntry(entry, notation),
    tokens: entryTokens(entry, notation),
    className: entryClassName(entry),
    ...(isExpandableEntry(entry) ? { entry } : {}),
  }));
  for (const { line, count } of dropped) rows.push({ line, text: droppedText(count), className: 'entry-dropped' });
  if (error) rows.push({ line: error.line ?? null, text: errorText(error), className: 'entry entry-error', error });
  return rows;
}

/** Rows are as tall as the editor's lines, which change with the font size setting. */
function useEditorLineHeight(editor: monaco.editor.IStandaloneCodeEditor | null): number {
  const [lineHeight, setLineHeight] = useState(FALLBACK_ROW_HEIGHT_PX);
  useEffect(() => {
    if (!editor) return undefined;
    const read = (): void => setLineHeight(editor.getOption(monaco.editor.EditorOption.lineHeight));
    read();
    const subscription = editor.onDidChangeConfiguration(read);
    return () => subscription.dispose();
  }, [editor]);
  return lineHeight;
}

interface ChronologicalOutputProps {
  editor: monaco.editor.IStandaloneCodeEditor | null;
  /** Entries in the order they appeared, hidden ones already left out. */
  entries: readonly Entry[];
  error: RunError | null;
  dropped: readonly DroppedCount[];
  stale: Staleness;
  lineActions: LineActions;
}

// Entries in the order the code produced them, each with its line number.
// A run can hold 10 000 entries, so only the rows in view are rendered.
export function ChronologicalOutput({ editor, entries, error, dropped, stale, lineActions }: ChronologicalOutputProps) {
  const openEntryMenu = useContext(EntryMenuContext);
  const inspect = useContext(InspectEntryContext);
  const inspectError = useContext(InspectErrorContext);
  const listRef = useRef<HTMLDivElement>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [viewHeight, setViewHeight] = useState(0);
  // Follows new entries like a terminal does, until the user scrolls up.
  const followsEndRef = useRef(true);
  const notation = useValueNotation();
  const rows = useMemo(() => toRows(entries, dropped, error, notation), [entries, dropped, error, notation]);
  const rowHeight = useEditorLineHeight(editor);

  useEffect(() => {
    const list = listRef.current;
    if (!list) return undefined;
    const observer = new ResizeObserver(([observed]) => setViewHeight(observed?.contentRect.height ?? 0));
    observer.observe(list);
    return () => observer.disconnect();
  }, []);

  useLayoutEffect(() => {
    const list = listRef.current;
    if (list && followsEndRef.current) list.scrollTop = list.scrollHeight;
  }, [rows.length]);

  const first = Math.max(0, Math.floor(scrollTop / rowHeight) - OVERSCAN_ROWS);
  const last = Math.min(rows.length, Math.ceil((scrollTop + viewHeight) / rowHeight) + OVERSCAN_ROWS);

  return (
    <div
      className="chronological"
      data-stale={isStale(stale)}
      ref={listRef}
      data-testid="chronological-output"
      onScroll={(event) => {
        const list = event.currentTarget;
        setScrollTop(list.scrollTop);
        followsEndRef.current = list.scrollTop + list.clientHeight >= list.scrollHeight - rowHeight;
      }}
      onMouseLeave={() => lineActions.highlightLine(null)}
    >
      <div className="chronological-rows" style={{ height: rows.length * rowHeight }}>
        {rows.slice(first, last).map((row, offset) => {
          const { line } = row;
          const rowStale = row.error ? stale.error : line === null ? stale.unattributed : stale.lines.has(line);
          return (
            <div
              key={first + offset}
              className={rowStale ? 'chronological-row output-stale' : 'chronological-row'}
              data-testid="chronological-entry"
              data-line={line ?? ''}
              style={{ top: (first + offset) * rowHeight, height: rowHeight, lineHeight: `${rowHeight}px` }}
              onMouseEnter={() => lineActions.highlightLine(line)}
              onClick={() => (line === null ? undefined : lineActions.goToLine(line))}
              onContextMenu={(event) => openEntryMenu(event, row.text)}
            >
              <span className="chronological-line">{line ?? '–'}</span>
              <span
                className={row.entry || row.error ? `${row.className} entry-expandable` : row.className}
                onClick={(event) => {
                  const { entry, error: rowError } = row;
                  if (!entry && !rowError) return;
                  event.stopPropagation();
                  if (entry) inspect(entry);
                  if (rowError) inspectError(rowError);
                }}
              >
                {row.tokens ? <ValueText tokens={row.tokens} /> : row.text}
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
}
