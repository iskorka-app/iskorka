import { createContext, useCallback, useEffect } from 'react';

import type { Entry, ValueExpandParams, ValueExpansion } from '@iskorka/engine-protocol';

import type { RunError } from '../engine/use-runner.ts';
import { errorStackFrames, errorText } from './run-error.ts';
import { entryValues } from './value-children.ts';
import { PAGE_SIZE, ValueTreeNode } from './ValueTreeNode.tsx';

/** Opens an entry in the value inspector. */
export const InspectEntryContext = createContext<(entry: Entry) => void>(() => undefined);
/** Opens a run's error in the inspector: its whole message, which its line may cut off, and its stack. */
export const InspectErrorContext = createContext<(error: RunError) => void>(() => undefined);

export interface InspectedEntry {
  kind: 'entry';
  entry: Entry;
  /** The run the entry came from; its handles are only good while that run keeps its values. */
  runId: string | null;
}

export interface InspectedError {
  kind: 'error';
  error: RunError;
  runId: string | null;
}

export type Inspected = InspectedEntry | InspectedError;

interface ValueInspectorProps {
  inspected: Inspected;
  /** What it shows is the previous run's: a newer run has started since. */
  stale: boolean;
  expand: (params: ValueExpandParams) => Promise<ValueExpansion>;
  onClose: () => void;
}

/** The tree of one entry's values, or an error with its stack, docked at the bottom of the output. */
export function ValueInspector({ inspected, stale, expand, onClose }: ValueInspectorProps) {
  const runId = inspected.kind === 'entry' ? inspected.runId : null;
  const expandHandle = useCallback(
    (handle: number, offset: number) => (runId ? expand({ runId, handle, offset, limit: PAGE_SIZE }) : Promise.reject(new Error('this entry has no run'))),
    [expand, runId],
  );

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  const line = inspected.kind === 'entry' ? inspected.entry.line : (inspected.error.line ?? null);
  return (
    <div
      className={stale ? 'value-inspector output-stale' : 'value-inspector'}
      data-testid="value-inspector"
      data-stale={stale}
      role="region"
      aria-label={inspected.kind === 'entry' ? 'Value' : 'Error'}
    >
      <div className="value-inspector-header">
        <span>
          {line === null ? 'Output without a line' : `Line ${line}`}
          {stale ? <span className="value-inspector-stale"> · From the previous run</span> : null}
        </span>
        <button type="button" className="value-inspector-close" aria-label="Close" data-testid="value-inspector-close" onClick={onClose}>
          ×
        </button>
      </div>
      <div className="value-inspector-tree">
        {inspected.kind === 'entry' ? (
          entryValues(inspected.entry).map((value, index) => <ValueTreeNode key={index} prefix="" node={value} expand={expandHandle} initiallyOpen />)
        ) : (
          <InspectedErrorText error={inspected.error} />
        )}
      </div>
    </div>
  );
}

function InspectedErrorText({ error }: { error: RunError }) {
  const frames = errorStackFrames(error);
  return (
    <div className="inspected-error" data-testid="inspected-error">
      <div className="entry-error">{errorText(error)}</div>
      {frames ? (
        <div className="inspected-error-stack" data-testid="inspected-error-stack">
          {frames}
        </div>
      ) : null}
    </div>
  );
}
