import { ListOrdered } from 'lucide-react';

import type { OutputOrder } from '../../../shared/settings.ts';
import { withShortcut } from '../controls/with-shortcut.ts';

const ICON_SIZE = 16;
const ICON_STROKE = 1.6;

interface OutputOrderButtonProps {
  /** The order the shown tab's output is in. */
  order: OutputOrder;
  /** The command's shortcut as the user set it; '' for none. */
  shortcut: string;
  onToggle: () => void;
}

// Beside the environment picker, as both belong to the shown tab: where it
// runs, and the order its output is in.
export function OutputOrderButton({ order, shortcut, onToggle }: OutputOrderButtonProps) {
  return (
    <button
      type="button"
      className="title-bar-button"
      title={withShortcut("This tab's output in the order it appeared", shortcut)}
      aria-label="Chronological output"
      aria-pressed={order === 'chronological'}
      data-testid="output-order-toggle"
      // Keeps focus in the editor, so typing goes on after a click here.
      onMouseDown={(event) => event.preventDefault()}
      onClick={onToggle}
    >
      <ListOrdered size={ICON_SIZE} strokeWidth={ICON_STROKE} />
    </button>
  );
}
