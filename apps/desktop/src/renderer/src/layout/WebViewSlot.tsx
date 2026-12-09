import { useLayoutEffect, useRef } from 'react';

interface WebViewSlotProps {
  draftId: string;
  /** Share of the output pane's height, or null to fill it (no output under it). */
  share: number | null;
  /**
   * Takes the page away while something of this document must be over it or
   * get the pointer there: a dialog, a splitter being dragged.
   */
  hidden: boolean;
}

// Where the web view panel shows a Browser draft's page. The
// page is a view of its own over the window, not part of this document, so
// the slot reports its place to main whenever it moves or resizes, and takes
// the page away when it unmounts.
export function WebViewSlot({ draftId, share, hidden }: WebViewSlotProps) {
  const slotRef = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const slot = slotRef.current;
    if (!slot || hidden) {
      window.iskorka.placeWebView(draftId, null);
      return undefined;
    }
    const report = (): void => {
      const { x, y, width, height } = slot.getBoundingClientRect();
      window.iskorka.placeWebView(draftId, { x, y, width, height });
    };
    report();
    // A move always comes with a resize here: a side panel or the splitter changes the pane's width too.
    const observer = new ResizeObserver(report);
    observer.observe(slot);
    window.addEventListener('resize', report);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', report);
      window.iskorka.placeWebView(draftId, null);
    };
  }, [draftId, hidden]);

  return <div ref={slotRef} className="web-view-slot" data-testid="web-view-slot" style={share === null ? { flex: 1 } : { flex: `0 0 ${share * 100}%` }} />;
}
