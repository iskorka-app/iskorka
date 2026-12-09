import { useRef } from 'react';
import type { KeyboardEvent, PointerEvent } from 'react';

import { DEFAULT_OUTPUT_SHARE, OUTPUT_SHARE_RANGE } from '../../../shared/settings.ts';

/** The narrowest the code and the output may get, in CSS pixels. */
const MIN_EDITOR_PX = 240;
const MIN_OUTPUT_PX = 160;
/** One arrow key press moves the splitter by this share of the width. */
const KEYBOARD_STEP = 0.02;

interface PaneSplitterProps {
  /** Width of the output pane as a share of the panes. */
  share: number;
  /** While dragging: the pane follows the pointer. */
  onPreview: (share: number) => void;
  /** On release, a key or a double-click: the share to keep. */
  onCommit: (share: number) => void;
}

function clampShare(share: number, width: number): number {
  const min = Math.max(OUTPUT_SHARE_RANGE.min, width > 0 ? MIN_OUTPUT_PX / width : 0);
  const max = Math.min(OUTPUT_SHARE_RANGE.max, width > 0 ? 1 - MIN_EDITOR_PX / width : 1);
  return Math.min(max, Math.max(min, share));
}

// The border between the code and the output. Drag it, move it with the arrow
// keys, or double-click it to go back to the default split.
export function PaneSplitter({ share, onPreview, onCommit }: PaneSplitterProps) {
  const draggingRef = useRef(false);
  const latestRef = useRef(share);
  latestRef.current = share;

  const shareAt = (element: HTMLElement, clientX: number): number => {
    const panes = element.parentElement?.getBoundingClientRect();
    if (!panes || panes.width <= 0) return share;
    return clampShare((panes.right - clientX) / panes.width, panes.width);
  };
  const widthOf = (element: HTMLElement): number => element.parentElement?.getBoundingClientRect().width ?? 0;

  return (
    <div
      className="pane-splitter"
      role="separator"
      aria-orientation="vertical"
      aria-label="Resize the output"
      aria-valuemin={Math.round(OUTPUT_SHARE_RANGE.min * 100)}
      aria-valuemax={Math.round(OUTPUT_SHARE_RANGE.max * 100)}
      aria-valuenow={Math.round(share * 100)}
      tabIndex={0}
      data-testid="pane-splitter"
      onPointerDown={(event: PointerEvent<HTMLDivElement>) => {
        event.currentTarget.setPointerCapture(event.pointerId);
        draggingRef.current = true;
      }}
      onPointerMove={(event: PointerEvent<HTMLDivElement>) => {
        if (draggingRef.current) onPreview(shareAt(event.currentTarget, event.clientX));
      }}
      onPointerUp={(event: PointerEvent<HTMLDivElement>) => {
        if (!draggingRef.current) return;
        draggingRef.current = false;
        event.currentTarget.releasePointerCapture(event.pointerId);
        onCommit(latestRef.current);
      }}
      onDoubleClick={() => onCommit(DEFAULT_OUTPUT_SHARE)}
      onKeyDown={(event: KeyboardEvent<HTMLDivElement>) => {
        const step = event.key === 'ArrowLeft' ? KEYBOARD_STEP : event.key === 'ArrowRight' ? -KEYBOARD_STEP : 0;
        if (step === 0) return;
        event.preventDefault();
        onCommit(clampShare(share + step, widthOf(event.currentTarget)));
      }}
    />
  );
}
