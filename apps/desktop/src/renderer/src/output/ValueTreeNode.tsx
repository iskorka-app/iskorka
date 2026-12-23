import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { ErrorCodes, ResponseError } from '@iskorka/engine-protocol';
import type { ValueChild, ValueExpansion, ValueNode } from '@iskorka/engine-protocol';

import { EXPAND_TIMEOUT_MS, EngineGoneError, ExpandTimeoutError } from '../engine/use-runner.ts';
import { formatValue, valueTokens } from './format-value.ts';
import { useValueNotation } from './value-notation.ts';
import { childCount, childPrefix, handleOf, isExpandable, previewChildren } from './value-children.ts';
import { ValueText } from './ValueText.tsx';

/** Children fetched per value/expand call. */
export const PAGE_SIZE = 100;

/** Opens a handle of the inspected entry's run at `offset`. */
export type ExpandHandle = (handle: number, offset: number) => Promise<ValueExpansion>;

function failureText(error: unknown): string {
  if (error instanceof ResponseError && error.code === ErrorCodes.valueExpired) return 'The values of this run are gone: a newer run replaced it.';
  if (error instanceof ExpandTimeoutError) return `No answer in ${EXPAND_TIMEOUT_MS / 1000} s: a getter may be stuck. The next run frees it.`;
  if (error instanceof EngineGoneError) return 'The values of this run are gone: its engine stopped. Run the code again to see them.';
  return error instanceof Error ? error.message : String(error);
}

interface ValueTreeNodeProps {
  /** `name: `, `key => ` or nothing (a root, a set item). */
  prefix: string;
  node: ValueNode;
  expand: ExpandHandle;
  initiallyOpen?: boolean;
}

function GetterNode({ prefix, node, expand }: Omit<ValueTreeNodeProps, 'initiallyOpen'>) {
  const notation = useValueNotation();
  const [result, setResult] = useState<{ value: ValueNode; threw: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const handle = handleOf(node);

  if (result) {
    return result.threw ? (
      <div className="value-node" data-testid="value-node" data-name={prefix}>
        <div className="value-row">
          <span className="value-toggle-space" />
          <span className="value-name">{prefix}</span>
          <span className="value-failure" data-testid="value-getter-threw">
            threw {formatValue(result.value, notation)}
          </span>
        </div>
      </div>
    ) : (
      <ValueTreeNode prefix={prefix} node={result.value} expand={expand} />
    );
  }
  return (
    <div className="value-node" data-testid="value-node" data-name={prefix}>
      <div className="value-row">
        <span className="value-toggle-space" />
        <span className="value-name">{prefix}</span>
        <button
          type="button"
          className="value-getter"
          data-testid="value-getter"
          title="Call the getter"
          disabled={handle === undefined || busy}
          onClick={async () => {
            if (handle === undefined) return;
            setBusy(true);
            setFailure(null);
            try {
              const expansion = await expand(handle, 0);
              if (expansion.kind === 'value') setResult({ value: expansion.value, threw: expansion.threw === true });
            } catch (error) {
              setFailure(failureText(error));
            } finally {
              setBusy(false);
            }
          }}
        >
          (…)
        </button>
        {failure ? (
          <span className="value-note value-failure" data-testid="value-node-message">
            {failure}
          </span>
        ) : null}
      </div>
    </div>
  );
}

// One node of the value tree: what the preview holds is shown at once, the
// rest comes from the engine a page at a time (value/expand by handle).
export function ValueTreeNode({ prefix, node, expand, initiallyOpen = false }: ValueTreeNodeProps) {
  const notation = useValueNotation();
  const [open, setOpen] = useState(initiallyOpen);
  const [fetched, setFetched] = useState<ValueChild[]>([]);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const preview = useMemo(() => previewChildren(node), [node]);
  const children = useMemo(() => [...preview, ...fetched], [preview, fetched]);
  const handle = handleOf(node);
  const total = childCount(node);
  const expandable = isExpandable(node);

  const loadMore = useCallback(async () => {
    if (handle === undefined) return;
    setBusy(true);
    setFailure(null);
    try {
      const page = await expand(handle, children.length);
      if (page.kind === 'children') setFetched((current) => [...current, ...page.children]);
    } catch (error) {
      setFailure(failureText(error));
    } finally {
      setBusy(false);
    }
  }, [children.length, expand, handle]);

  // A node open from the start whose preview holds no children (a DOM node) loads its first page by itself.
  const loadedAtOpenRef = useRef(false);
  useEffect(() => {
    if (!initiallyOpen || loadedAtOpenRef.current || !expandable || preview.length > 0) return;
    loadedAtOpenRef.current = true;
    void loadMore();
  }, [initiallyOpen, expandable, preview.length, loadMore]);

  if (node.kind === 'getter') return <GetterNode prefix={prefix} node={node} expand={expand} />;

  const toggle = (): void => {
    setOpen(!open);
    if (!open && children.length === 0) void loadMore();
  };
  const left = total - children.length;
  return (
    <div className="value-node" data-testid="value-node" data-name={prefix}>
      <div className="value-row">
        {expandable ? (
          <button type="button" className="value-toggle" aria-expanded={open} data-testid="value-node-toggle" onClick={toggle}>
            {open ? '▾' : '▸'}
          </button>
        ) : (
          <span className="value-toggle-space" />
        )}
        <span className="value-name">{prefix}</span>
        <span className="value-preview">
          <ValueText tokens={valueTokens(node, notation)} />
        </span>
      </div>
      {open && expandable ? (
        <div className="value-children">
          {children.map((child, index) => (
            <ValueTreeNode key={index} prefix={childPrefix(child, notation)} node={child.value} expand={expand} />
          ))}
          {busy ? <div className="value-note">Loading…</div> : null}
          {!busy && handle !== undefined && left > 0 ? (
            <button type="button" className="value-more" data-testid="value-more" onClick={() => void loadMore()}>
              Show {Math.min(PAGE_SIZE, left)} more of {left}
            </button>
          ) : null}
          {failure ? (
            <div className="value-note value-failure" data-testid="value-node-message">
              {failure}
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
