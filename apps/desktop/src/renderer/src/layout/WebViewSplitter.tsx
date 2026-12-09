import { useRef } from 'react';
import type { KeyboardEvent, PointerEvent } from 'react';

import { DEFAULT_WEB_VIEW_SHARE, WEB_VIEW_SHARE_RANGE } from '../../../shared/settings.ts';

/** One arrow key press moves the splitter by this share of the height. */
const KEYBOARD_STEP = 0.02;

interface WebViewSplitterProps {
  /** Height of the web view as a share of the output pane. */
  share: number;
  onPreview: (share: number) => void;
  onCommit: (share: number) => void;
}

const clampShare = (share: number): number => Math.min(WEB_VIEW_SHARE_RANGE.max, Math.max(WEB_VIEW_SHARE_RANGE.min, share));

// The border between a Browser draft's output and its page below.
// Like the pane splitter: drag it, move it with the arrow keys, or
// double-click it to go back to the default split.
export function WebViewSplitter({ share, onPreview, onCommit }: WebViewSplitterProps) {
  const draggingRef = useRef(false);
  const latestRef = useRef(share);
  latestRef.current = share;

  const shareAt = (element: HTMLElement, clientY: number): number => {
    const pane = element.parentElement?.getBoundingClientRect();
    if (!pane || pane.height <= 0) return share;
    return clampShare((pane.bottom - clientY) / pane.height);
  };

  return (
    <div
      className="web-view-splitter"
      role="separator"
      aria-orientation="horizontal"
      aria-label="Resize the web view"
      aria-valuemin={Math.round(WEB_VIEW_SHARE_RANGE.min * 100)}
      aria-valuemax={Math.round(WEB_VIEW_SHARE_RANGE.max * 100)}
      aria-valuenow={Math.round(share * 100)}
      tabIndex={0}
      data-testid="web-view-splitter"
      onPointerDown={(event: PointerEvent<HTMLDivElement>) => {
        event.currentTarget.setPointerCapture(event.pointerId);
        draggingRef.current = true;
      }}
      onPointerMove={(event: PointerEvent<HTMLDivElement>) => {
        if (draggingRef.current) onPreview(shareAt(event.currentTarget, event.clientY));
      }}
      onPointerUp={(event: PointerEvent<HTMLDivElement>) => {
        if (!draggingRef.current) return;
        draggingRef.current = false;
        event.currentTarget.releasePointerCapture(event.pointerId);
        onCommit(latestRef.current);
      }}
      onDoubleClick={() => onCommit(DEFAULT_WEB_VIEW_SHARE)}
      onKeyDown={(event: KeyboardEvent<HTMLDivElement>) => {
        const step = event.key === 'ArrowUp' ? KEYBOARD_STEP : event.key === 'ArrowDown' ? -KEYBOARD_STEP : 0;
        if (step === 0) return;
        event.preventDefault();
        onCommit(clampShare(share + step));
      }}
    />
  );
}
