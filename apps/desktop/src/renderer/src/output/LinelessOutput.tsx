import { useContext } from 'react';

import type { Entry } from '@iskorka/engine-protocol';

import type { RunError } from '../engine/use-runner.ts';
import { DroppedNote } from './DroppedNote.tsx';
import type { Staleness } from './stale-output.ts';
import { entryClassName } from './entries.ts';
import { EntryMenuContext } from './EntryMenu.tsx';
import { errorText } from './run-error.ts';
import { isExpandableEntry } from './value-children.ts';
import { entryTokens, formatEntry } from './format-value.ts';
import { useValueNotation } from './value-notation.ts';
import { InspectEntryContext, InspectErrorContext } from './ValueInspector.tsx';
import { ValueText } from './ValueText.tsx';

interface LinelessOutputProps {
  unattributed: Entry[];
  /** Shown here only when it has no line of its own. */
  error: RunError | null;
  droppedUnattributed: number | undefined;
  stale: Staleness;
}

/** Output that belongs to no line: library output and an error without a line. */
export function LinelessOutput({ unattributed, error, droppedUnattributed, stale }: LinelessOutputProps) {
  const notation = useValueNotation();
  const openEntryMenu = useContext(EntryMenuContext);
  const inspect = useContext(InspectEntryContext);
  const inspectError = useContext(InspectErrorContext);
  return (
    <>
      {unattributed.length > 0 ? (
        <section className={stale.unattributed ? 'output-unattributed output-stale' : 'output-unattributed'} data-testid="unattributed-entries" aria-label="Output without a line">
          <div className="output-unattributed-header" aria-hidden="true">
            Output without a line
          </div>
          {unattributed.map((entry, index) => (
            <div
              key={index}
              className={entryClassName(entry)}
              data-testid="unattributed-entry"
              onContextMenu={(event) => openEntryMenu(event, formatEntry(entry, notation))}
              onClick={() => (isExpandableEntry(entry) ? inspect(entry) : undefined)}
            >
              <ValueText tokens={entryTokens(entry, notation)} />
            </div>
          ))}
          <DroppedNote count={droppedUnattributed} />
        </section>
      ) : null}
      {error && error.line === undefined ? (
        <div
          className={stale.error ? 'output-error entry-expandable output-stale' : 'output-error entry-expandable'}
          data-testid="run-error"
          onContextMenu={(event) => openEntryMenu(event, errorText(error))}
          onClick={() => inspectError(error)}
        >
          {errorText(error)}
        </div>
      ) : null}
    </>
  );
}
