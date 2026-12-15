import { Fragment, useContext, useEffect, useMemo, useRef, useState } from 'react';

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

/** Left and right inset of a line (see .output-line). */
const LINE_INSET_PX = 24;

interface OutputPaneProps {
  editor: monaco.editor.IStandaloneCodeEditor | null;
  entries: SplitEntries;
  stale: Staleness;
  error: RunError | null;
  dropped: DroppedCount[];
  lineActions: LineActions;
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
    ];
    bump();
    return () => subscriptions.forEach((subscription) => subscription.dispose());
  }, [editor]);
  return version;
}

function EntryList({ entries }: { entries: Entry[] }) {
  const notation = useValueNotation();
  const openEntryMenu = useContext(EntryMenuContext);
  const inspect = useContext(InspectEntryContext);
  return entries.map((entry, index) => {
    const expandable = isExpandableEntry(entry);
    return (
      <Fragment key={index}>
        {index > 0 ? ENTRY_SEPARATOR : null}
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

export function OutputPane({ editor, entries, stale, error, dropped, lineActions }: OutputPaneProps) {
  const notation = useValueNotation();
  const openEntryMenu = useContext(EntryMenuContext);
  const inspect = useContext(InspectEntryContext);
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

  // Monospace output: how many entries fit is a matter of character counts.
  const visibleCount = (row: (typeof rows)[number]): number => {
    if (charWidth <= 0 || linesWidth <= 0) return row.entries.length;
    const droppedCount = droppedByLine.get(row.line);
    const reserved = (droppedCount ? ENTRY_SEPARATOR.length + droppedText(droppedCount).length : 0)
      + (row.error ? ENTRY_SEPARATOR.length + row.error.name.length + 2 + row.error.message.length : 0);
    const availableChars = Math.floor((linesWidth - LINE_INSET_PX) / charWidth) - reserved;
    return fitEntries(row.entries.map((entry) => formatEntry(entry, notation).length), availableChars, ENTRY_SEPARATOR.length);
  };
  const expandedRow = rows.find((row) => row.line === expandedLine && row.entries.length > 0);

  return (
    <div className="output" data-stale={isStale(stale)}>
      <div className="output-lines" ref={linesRef}>
        {rows.map((row) => {
          const shown = visibleCount(row);
          const hidden = row.entries.length - shown;
          // Only the previous run's error makes an entry-less row stale; a syntax error is current.
          const rowStale = stale.lines.has(row.line) || (row.entries.length === 0 && row.error !== null && stale.error);
          return (
            <div
              key={row.line}
              className={rowStale ? 'output-line output-stale' : 'output-line'}
              data-testid="output-line"
              data-line={row.line}
              style={{ top: row.top, height: row.height, lineHeight: `${row.height}px` }}
              onMouseEnter={() => lineActions.highlightLine(row.line)}
              onMouseLeave={() => lineActions.highlightLine(null)}
              onClick={() => lineActions.goToLine(row.line)}
            >
              <span className="output-line-entries">
                <EntryList entries={row.entries.slice(0, shown)} />
                {hidden > 0 ? (
                  <>
                    {ENTRY_SEPARATOR}
                    <button
                      type="button"
                      className="more-entries"
                      data-testid="more-entries"
                      aria-expanded={expandedLine === row.line}
                      onMouseDown={(event) => event.preventDefault()}
                      onClick={(event) => {
                        // The row itself moves the cursor; this button only unfolds the list.
                        event.stopPropagation();
                        setExpandedLine(expandedRef.current === row.line ? null : row.line);
                      }}
                    >
                      +{hidden}
                    </button>
                  </>
                ) : null}
                {row.error ? (
                  <>
                    {row.entries.length > 0 ? ENTRY_SEPARATOR : null}
                    <RowError error={row.error} stale={stale.error} />
                  </>
                ) : null}
              </span>
              {/* Kept outside the clipped entries, so the count stays visible on a long line. */}
              <DroppedNote count={droppedByLine.get(row.line)} />
            </div>
          );
        })}
        {expandedRow ? (
          <div
            className="line-entries-list"
            data-testid="line-entries-list"
            aria-label={`All entries of line ${expandedRow.line}`}
            style={{ top: expandedRow.top + expandedRow.height }}
          >
            {expandedRow.entries.map((entry, index) => (
              <div
                key={index}
                className={entryClassName(entry)}
                data-testid="line-entries-item"
                onContextMenu={(event) => openEntryMenu(event, formatEntry(entry, notation))}
                onClick={() => (isExpandableEntry(entry) ? inspect(entry) : undefined)}
              >
                <ValueText tokens={entryTokens(entry, notation)} />
              </div>
            ))}
            {droppedByLine.get(expandedRow.line) ? (
              <div className="entry-dropped">{droppedText(droppedByLine.get(expandedRow.line) ?? 0)}</div>
            ) : null}
          </div>
        ) : null}
      </div>
      <LinelessOutput unattributed={unattributed} error={error} droppedUnattributed={droppedByLine.get(null)} stale={stale} />
    </div>
  );
}
