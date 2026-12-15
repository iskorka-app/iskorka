import { Fragment, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';

import type { DroppedCount, Entry } from '@iskorka/engine-protocol';

import type { LineActions } from '../editor/line-actions.ts';
import { monaco } from '../editor/monaco.ts';
import type { RunError } from '../engine/use-runner.ts';
import { DroppedNote } from './DroppedNote.tsx';
import { ENTRY_SEPARATOR, droppedText, entryClassName } from './entries.ts';
import type { SplitEntries } from './entries.ts';
import { EntryMenuContext } from './EntryMenu.tsx';
import { fitEntries } from './fit-entries.ts';
import { entryTokens, formatEntry } from './format-value.ts';
import { useValueNotation } from './value-notation.ts';
import { LinelessOutput } from './LinelessOutput.tsx';
import { isExpandableEntry } from './value-children.ts';
import { errorText } from './run-error.ts';
import { InspectEntryContext, InspectErrorContext } from './ValueInspector.tsx';
import { ValueText } from './ValueText.tsx';
import { isStale } from './stale-output.ts';
import type { Staleness } from './stale-output.ts';
import { layoutWrappedOutput } from './wrap-layout.ts';

/** Left and right inset of a line (see .output-line). */
const LINE_INSET_PX = 24;

interface OutputPaneProps {
  editor: monaco.editor.IStandaloneCodeEditor | null;
  entries: SplitEntries;
  stale: Staleness;
  error: RunError | null;
  dropped: DroppedCount[];
  lineActions: LineActions;
  /** Long values wrap and take the room down to the next line with output. */
  wrap: boolean;
  /** A run is going: gaps in the code may grow but not shrink. */
  running: boolean;
}

// Re-renders whenever the editor scrolls, resizes or changes, so every entry
// stays opposite its line (a DOM overlay positioned from editor geometry).
function useEditorGeometryVersion(editor: monaco.editor.IStandaloneCodeEditor | null): number {
  const [version, setVersion] = useState(0);
  useEffect(() => {
    if (!editor) return undefined;
    const bump = (): void => setVersion((current) => current + 1);
    const subscriptions = [
      // Switching drafts swaps the model; entries may arrive before the swap.
      editor.onDidChangeModel(bump),
      editor.onDidScrollChange(bump),
      editor.onDidLayoutChange(bump),
      editor.onDidChangeModelContent(bump),
      editor.onDidChangeConfiguration(bump),
      // A gap in the code moves the lines below it without a scroll when all the code fits in the window.
      editor.onDidContentSizeChange(bump),
    ];
    bump();
    return () => subscriptions.forEach((subscription) => subscription.dispose());
  }, [editor]);
  return version;
}

// Gaps under lines of code (view zones), where wrapped values need more room
// than the code gives them. Returns the gaps open now. Switching the editor's
// model drops its view zones, so they are opened again on the new one.
function useCodeGaps(editor: monaco.editor.IStandaloneCodeEditor | null, gaps: ReadonlyMap<number, number>): ReadonlyMap<number, number> {
  const idsRef = useRef<string[]>([]);
  const standingRef = useRef<ReadonlyMap<number, number>>(new Map());
  const [modelVersion, setModelVersion] = useState(0);
  const key = [...gaps].map(([line, height]) => `${line}:${height}`).join(',');
  useEffect(() => {
    if (!editor) return undefined;
    const subscription = editor.onDidChangeModel(() => {
      idsRef.current = [];
      standingRef.current = new Map();
      setModelVersion((current) => current + 1);
    });
    return () => {
      subscription.dispose();
      editor.changeViewZones((accessor) => idsRef.current.forEach((id) => accessor.removeZone(id)));
      idsRef.current = [];
      standingRef.current = new Map();
    };
  }, [editor]);
  useEffect(() => {
    if (!editor) return;
    editor.changeViewZones((accessor) => {
      idsRef.current.forEach((id) => accessor.removeZone(id));
      idsRef.current = [...gaps].map(([line, height]) => accessor.addZone({ afterLineNumber: line, heightInPx: height, domNode: document.createElement('div') }));
    });
    standingRef.current = new Map(gaps);
    // key stands for the gaps; modelVersion opens them again on a new model.
  }, [editor, key, modelVersion]);
  return standingRef.current;
}

/** A line's entries in a row, or `stacked`, one under another when the line is unfolded. */
function EntryList({ entries, stacked = false }: { entries: Entry[]; stacked?: boolean }) {
  const notation = useValueNotation();
  const openEntryMenu = useContext(EntryMenuContext);
  const inspect = useContext(InspectEntryContext);
  return entries.map((entry, index) => {
    const expandable = isExpandableEntry(entry);
    return (
      <Fragment key={index}>
        {index > 0 && !stacked ? ENTRY_SEPARATOR : null}
        <span
          className={expandable ? `${entryClassName(entry)} entry-expandable` : entryClassName(entry)}
          data-testid="entry"
          onContextMenu={(event) => openEntryMenu(event, formatEntry(entry, notation))}
          onClick={(event) => {
            // A value with children opens in the inspector; anything else moves the cursor (the row's click).
            if (!expandable) return;
            event.stopPropagation();
            inspect(entry);
          }}
        >
          <ValueText tokens={entryTokens(entry, notation)} />
        </span>
      </Fragment>
    );
  });
}

/** A run's error on its line; the line may cut it off, so a click opens it whole in the inspector. */
function RowError({ error, stale }: { error: RunError; stale: boolean }) {
  const openEntryMenu = useContext(EntryMenuContext);
  const inspectError = useContext(InspectErrorContext);
  return (
    <span
      className={stale ? 'entry entry-error entry-expandable output-stale' : 'entry entry-error entry-expandable'}
      data-testid="line-error"
      onContextMenu={(event) => openEntryMenu(event, errorText(error))}
      onClick={(event) => {
        // The row moves the cursor; the error opens in the inspector instead.
        event.stopPropagation();
        inspectError(error);
      }}
    >
      {errorText(error)}
    </span>
  );
}

function useElementWidth(): [(element: HTMLElement | null) => void, number] {
  const [element, setElement] = useState<HTMLElement | null>(null);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    if (!element) return undefined;
    const observer = new ResizeObserver(([observed]) => setWidth(observed?.contentRect.width ?? 0));
    observer.observe(element);
    return () => observer.disconnect();
  }, [element]);
  return [setElement, width];
}

export function OutputPane({ editor, entries, stale, error, dropped, lineActions, wrap, running }: OutputPaneProps) {
  const notation = useValueNotation();
  const geometryVersion = useEditorGeometryVersion(editor);
  const [linesRef, linesWidth] = useElementWidth();
  const [expandedLine, setExpandedLine] = useState<number | null>(null);
  const expandedRef = useRef(expandedLine);
  expandedRef.current = expandedLine;

  useEffect(() => {
    if (expandedLine === null) return undefined;
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') setExpandedLine(null);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [expandedLine]);
  const { byLine, unattributed } = entries;
  const droppedByLine = useMemo(() => new Map(dropped.map((item) => [item.line, item.count])), [dropped]);

  const rows = useMemo(() => {
    const model = editor?.getModel();
    if (!editor || !model) return [];
    const lineHeight = editor.getOption(monaco.editor.EditorOption.lineHeight);
    const scrollTop = editor.getScrollTop();
    const errorLine = error?.line;
    const lines = new Set([...byLine.keys(), ...(errorLine === undefined ? [] : [errorLine])]);
    return [...lines]
      .filter((line) => line <= model.getLineCount())
      .sort((a, b) => a - b)
      .map((line) => ({
        line,
        top: editor.getTopForLineNumber(line) - scrollTop,
        height: lineHeight,
        entries: byLine.get(line) ?? [],
        error: line === errorLine ? error : null,
      }));
    // geometryVersion is the signal that the editor geometry changed.
  }, [editor, byLine, error, geometryVersion]);

  const fontInfo = editor?.getOption(monaco.editor.EditorOption.fontInfo);
  const charWidth = fontInfo?.typicalHalfwidthCharacterWidth ?? 0;
  const columns = charWidth > 0 && linesWidth > 0 ? Math.floor((linesWidth - LINE_INSET_PX) / charWidth) : 0;

  // Lines whose text may take more than one row: longer than the pane is wide, or with a line break.
  // Monospace text shorter than that fits one row, so only these lines are measured.
  const textShapes = useMemo(() => {
    const shapes = new Map<number, { length: number; multiline: boolean }>();
    const errorLine = error?.line;
    for (const line of new Set([...byLine.keys(), ...(errorLine === undefined ? [] : [errorLine])])) {
      const texts = (byLine.get(line) ?? []).map((entry) => formatEntry(entry, notation));
      if (error && line === errorLine) texts.push(errorText(error));
      const droppedCount = droppedByLine.get(line);
      if (droppedCount) texts.push(droppedText(droppedCount));
      const length = texts.reduce((sum, text, index) => sum + text.length + (index > 0 ? ENTRY_SEPARATOR.length : 0), 0);
      shapes.set(line, { length, multiline: texts.some((text) => text.includes('\n')) });
    }
    return shapes;
  }, [byLine, error, droppedByLine, notation]);

  // Wrapped values: their heights as drawn, then the gaps they need in the code.
  const [valueHeights, setValueHeights] = useState<ReadonlyMap<number, number>>(new Map());
  const rowElementsRef = useRef(new Map<number, HTMLDivElement>());
  // Without wrapping only an unfolded line is taller than its line of code.
  const laidOut = wrap || expandedLine !== null;
  const mayBeTall = (line: number): boolean => {
    if (line === expandedLine) return true;
    const shape = textShapes.get(line);
    return wrap && columns > 0 && shape !== undefined && (shape.multiline || shape.length > columns);
  };
  useLayoutEffect(() => {
    if (!laidOut) return;
    const measured = new Map([...rowElementsRef.current].filter(([line]) => mayBeTall(line)).map(([line, element]) => [line, element.offsetHeight]));
    const same = measured.size === valueHeights.size && [...measured].every(([line, height]) => valueHeights.get(line) === height);
    if (!same) setValueHeights(measured);
  });
  const [gaps, setGaps] = useState<ReadonlyMap<number, number>>(new Map());
  const standing = useCodeGaps(editor, gaps);
  const layout = useMemo(() => {
    const model = editor?.getModel();
    if (!laidOut || !editor || !model) return null;
    const lineHeight = editor.getOption(monaco.editor.EditorOption.lineHeight);
    // The code's geometry as if no gaps were open: the layout decides them anew.
    const gapsAbove = (line: number): number => [...standing].reduce((sum, [after, height]) => (after < line ? sum + height : sum), 0);
    const allGaps = [...standing.values()].reduce((sum, height) => sum + height, 0);
    return layoutWrappedOutput({
      rows: rows.map((row) => ({ line: row.line, height: valueHeights.get(row.line) ?? lineHeight })),
      topOf: (line) => editor.getTopForLineNumber(line) - gapsAbove(line),
      contentBottom: editor.getContentHeight() - allGaps,
      lineCount: model.getLineCount(),
      lineHeight,
      standing,
      holdGaps: running,
    });
  }, [editor, laidOut, rows, valueHeights, standing, running]);
  const nextGaps = layout?.gaps;
  useEffect(() => {
    const wanted = nextGaps ?? new Map<number, number>();
    setGaps((current) => (current.size === wanted.size && [...wanted].every(([line, height]) => current.get(line) === height) ? current : wanted));
  }, [nextGaps]);

  // Monospace output: how many entries fit is a matter of character counts.
  const visibleCount = (row: (typeof rows)[number]): number => {
    if (charWidth <= 0 || linesWidth <= 0) return row.entries.length;
    const droppedCount = droppedByLine.get(row.line);
    const reserved = (droppedCount ? ENTRY_SEPARATOR.length + droppedText(droppedCount).length : 0)
      + (row.error ? ENTRY_SEPARATOR.length + row.error.name.length + 2 + row.error.message.length : 0);
    // A wrapped line fits entries in every row of its room.
    const rowsOfRoom = wrap && layout ? Math.max(1, Math.floor((layout.room.get(row.line) ?? row.height) / row.height)) : 1;
    const availableChars = Math.floor((linesWidth - LINE_INSET_PX) / charWidth) * rowsOfRoom - reserved;
    return fitEntries(row.entries.map((entry) => formatEntry(entry, notation).length), availableChars, ENTRY_SEPARATOR.length);
  };

  return (
    <div className="output" data-stale={isStale(stale)}>
      <div className="output-lines" ref={linesRef}>
        {rows.map((row) => {
          // An unfolded line shows all its entries, one under another, and moves the code below apart.
          const unfolded = expandedLine === row.line && row.entries.length > 0;
          const shown = unfolded ? row.entries.length : visibleCount(row);
          const hidden = row.entries.length - shown;
          // Only a line that may take more rows gets a height of its own; the rest stay one row high, cheaper to lay out.
          const tall = unfolded || (wrap && mayBeTall(row.line));
          // Only the previous run's error makes an entry-less row stale; a syntax error is current.
          const rowStale = stale.lines.has(row.line) || (row.entries.length === 0 && row.error !== null && stale.error);
          return (
            <div
              key={row.line}
              ref={(element) => {
                if (element) rowElementsRef.current.set(row.line, element);
                else rowElementsRef.current.delete(row.line);
              }}
              className={`output-line${wrap ? ' output-line-wrap' : ''}${unfolded ? ' output-line-unfolded' : ''}${rowStale ? ' output-stale' : ''}`}
              data-testid="output-line"
              data-line={row.line}
              style={tall ? { top: row.top, minHeight: row.height, lineHeight: `${row.height}px` } : { top: row.top, height: row.height, lineHeight: `${row.height}px` }}
              onMouseEnter={() => lineActions.highlightLine(row.line)}
              onMouseLeave={() => lineActions.highlightLine(null)}
              onClick={() => lineActions.goToLine(row.line)}
            >
              <span className="output-line-entries">
                <EntryList entries={row.entries.slice(0, shown)} stacked={unfolded} />
                {hidden > 0 || unfolded ? (
                  <>
                    {unfolded ? null : ENTRY_SEPARATOR}
                    <button
                      type="button"
                      className="more-entries"
                      data-testid="more-entries"
                      aria-expanded={unfolded}
                      onMouseDown={(event) => event.preventDefault()}
                      onClick={(event) => {
                        // The row itself moves the cursor; this button only folds and unfolds the line.
                        event.stopPropagation();
                        setExpandedLine(expandedRef.current === row.line ? null : row.line);
                      }}
                    >
                      {unfolded ? 'Show less' : `+${hidden}`}
                    </button>
                  </>
                ) : null}
                {row.error ? (
                  <>
                    {row.entries.length > 0 && !unfolded ? ENTRY_SEPARATOR : null}
                    <RowError error={row.error} stale={stale.error} />
                  </>
                ) : null}
                {tall ? <DroppedNote count={droppedByLine.get(row.line)} /> : null}
              </span>
              {/* Kept outside the clipped entries, so the count stays visible on a long line. */}
              {tall ? null : <DroppedNote count={droppedByLine.get(row.line)} />}
            </div>
          );
        })}
      </div>
      <LinelessOutput unattributed={unattributed} error={error} droppedUnattributed={droppedByLine.get(null)} stale={stale} />
    </div>
  );
}
