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
import { estimateRowCount, rowAt, rowOffsets } from './chronological-layout.ts';

/** Rows rendered above and below the visible ones, so fast scrolling shows no gaps. */
const OVERSCAN_ROWS = 10;
const FALLBACK_ROW_HEIGHT_PX = 19;
/** A folded value shows this many rows, then a button for the rest. */
export const FOLDED_ROWS = 10;
/** Room the row's sides and the line number take, in characters (see .chronological-row, .chronological-line). */
const ROW_CHROME_CHARS = 8;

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
  /** Long values wrap; rows are as tall as their values. */
  wrap: boolean;
  /** With wrap: a value longer than FOLDED_ROWS rows is folded until its button opens it. */
  foldLong: boolean;
}

// Entries in the order the code produced them, each with its line number.
// A run can hold 10 000 entries, so only the rows in view are rendered.
export function ChronologicalOutput({ editor, entries, error, dropped, stale, lineActions, wrap, foldLong }: ChronologicalOutputProps) {
  const openEntryMenu = useContext(EntryMenuContext);
  const inspect = useContext(InspectEntryContext);
  const inspectError = useContext(InspectErrorContext);
  const listRef = useRef<HTMLDivElement>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [viewHeight, setViewHeight] = useState(0);
  const [viewWidth, setViewWidth] = useState(0);
  // Follows new entries like a terminal does, until the user scrolls up.
  const followsEndRef = useRef(true);
  const notation = useValueNotation();
  const rows = useMemo(() => toRows(entries, dropped, error, notation), [entries, dropped, error, notation]);
  const rowHeight = useEditorLineHeight(editor);

  useEffect(() => {
    const list = listRef.current;
    if (!list) return undefined;
    const observer = new ResizeObserver(([observed]) => {
      setViewHeight(observed?.contentRect.height ?? 0);
      setViewWidth(observed?.contentRect.width ?? 0);
    });
    observer.observe(list);
    return () => observer.disconnect();
  }, []);

  // Wrapped rows: each as tall as its value. Drawn rows are measured; the rest are estimated from their length.
  const charWidth = editor?.getOption(monaco.editor.EditorOption.fontInfo).typicalHalfwidthCharacterWidth ?? rowHeight / 2;
  const columns = Math.floor(viewWidth / charWidth) - ROW_CHROME_CHARS;
  const measuredRef = useRef(new Map<number, number>());
  const elementsRef = useRef(new Map<number, HTMLDivElement>());
  const [measureVersion, setMeasureVersion] = useState(0);
  // Rows a folded value hides, as drawn.
  const hiddenRowsRef = useRef(new Map<number, number>());
  const [opened, setOpened] = useState<ReadonlySet<number>>(new Set());
  // A new run, a new width or a new font: the old measures belong to other rows.
  const shapeKey = `${columns}:${rowHeight}:${foldLong}`;
  const shapeRef = useRef(shapeKey);
  const rowCountRef = useRef(rows.length);
  if (shapeRef.current !== shapeKey || rows.length < rowCountRef.current) {
    shapeRef.current = shapeKey;
    measuredRef.current = new Map();
    hiddenRowsRef.current = new Map();
    if (rows.length < rowCountRef.current) setOpened(new Set());
  }
  rowCountRef.current = rows.length;
  const folded = (index: number, row: ChronologicalRow): boolean => foldLong && !opened.has(index) && estimateRowCount(row.text, columns) > FOLDED_ROWS;
  const offsets = useMemo(() => {
    if (!wrap) return null;
    return rowOffsets(
      rows.map((row, index) => {
        const measured = measuredRef.current.get(index);
        if (measured !== undefined) return measured;
        const estimated = estimateRowCount(row.text, columns);
        // A folded value: its first rows and the row of its button.
        return (foldLong && !opened.has(index) && estimated > FOLDED_ROWS ? FOLDED_ROWS + 1 : estimated) * rowHeight;
      }),
    );
    // measureVersion is the signal that measuredRef changed.
  }, [wrap, rows, columns, rowHeight, foldLong, opened, measureVersion]);

  useLayoutEffect(() => {
    const list = listRef.current;
    if (!wrap || !offsets || !list) return;
    let changed = false;
    let shiftAbove = 0;
    for (const [index, element] of elementsRef.current) {
      const foldedValue = element.querySelector<HTMLElement>('.entry-folded');
      if (foldedValue) {
        const hidden = Math.round((foldedValue.scrollHeight - foldedValue.clientHeight) / rowHeight);
        if (hiddenRowsRef.current.get(index) !== hidden) {
          hiddenRowsRef.current.set(index, hidden);
          changed = true;
        }
      }
      const height = element.offsetHeight;
      const before = (offsets[index + 1] ?? 0) - (offsets[index] ?? 0);
      if (height === before) continue;
      measuredRef.current.set(index, height);
      changed = true;
      // A row above the view that grows or shrinks would move what is in view.
      if ((offsets[index] ?? 0) < list.scrollTop) shiftAbove += height - before;
    }
    if (!changed) return;
    if (shiftAbove !== 0 && !followsEndRef.current) list.scrollTop += shiftAbove;
    setMeasureVersion((current) => current + 1);
  });

  const totalHeight = offsets ? (offsets.at(-1) ?? 0) : rows.length * rowHeight;
  useLayoutEffect(() => {
    const list = listRef.current;
    if (list && followsEndRef.current) list.scrollTop = list.scrollHeight;
  }, [rows.length, totalHeight]);

  const first = Math.max(0, (offsets ? rowAt(offsets, scrollTop) : Math.floor(scrollTop / rowHeight)) - OVERSCAN_ROWS);
  const last = Math.min(rows.length, (offsets ? rowAt(offsets, scrollTop + viewHeight) + 1 : Math.ceil((scrollTop + viewHeight) / rowHeight)) + OVERSCAN_ROWS);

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
      <div className="chronological-rows" style={{ height: totalHeight }}>
        {rows.slice(first, last).map((row, offset) => {
          const { line } = row;
          const index = first + offset;
          const isFolded = wrap && folded(index, row);
          const foldable = wrap && foldLong && estimateRowCount(row.text, columns) > FOLDED_ROWS;
          const rowStale = row.error ? stale.error : line === null ? stale.unattributed : stale.lines.has(line);
          return (
            <div
              key={index}
              ref={(element) => {
                if (element) elementsRef.current.set(index, element);
                else elementsRef.current.delete(index);
              }}
              className={`chronological-row${wrap ? ' chronological-row-wrap' : ''}${rowStale ? ' output-stale' : ''}`}
              data-testid="chronological-entry"
              data-line={line ?? ''}
              style={
                wrap
                  ? { top: offsets?.[index] ?? 0, lineHeight: `${rowHeight}px` }
                  : { top: index * rowHeight, height: rowHeight, lineHeight: `${rowHeight}px` }
              }
              onMouseEnter={() => lineActions.highlightLine(line)}
              onClick={() => (line === null ? undefined : lineActions.goToLine(line))}
              onContextMenu={(event) => openEntryMenu(event, row.text)}
            >
              <span className="chronological-line">{line ?? '–'}</span>
              <span className="chronological-value">
                <span
                  className={`${row.entry || row.error ? `${row.className} entry-expandable` : row.className}${isFolded ? ' entry-folded' : ''}`}
                  data-testid="chronological-value"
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
                {foldable ? (
                  <button
                    type="button"
                    className="fold-toggle"
                    data-testid="fold-toggle"
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={(event) => {
                      // The row moves the cursor; this button only folds and unfolds the value.
                      event.stopPropagation();
                      setOpened((current) => {
                        const next = new Set(current);
                        if (next.has(index)) next.delete(index);
                        else next.add(index);
                        return next;
                      });
                    }}
                  >
                    {isFolded ? `${hiddenRowsRef.current.get(index) ?? estimateRowCount(row.text, columns) - FOLDED_ROWS} more lines` : 'Show less'}
                  </button>
                ) : null}
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
}
