import { X } from 'lucide-react';
import type { ReactNode } from 'react';

interface SidePanelProps {
  title: string;
  testId: string;
  onClose: () => void;
  children: ReactNode;
}

/** The panel an Activity Bar icon opens beside it. */
export function SidePanel({ title, testId, onClose, children }: SidePanelProps) {
  return (
    <aside className="side-panel" aria-label={title} data-testid={testId}>
      <header className="side-panel-header">
        <span>{title}</span>
        <button type="button" className="panel-icon-button" aria-label="Close the panel" onClick={onClose}>
          <X size={14} />
        </button>
      </header>
      <div className="side-panel-body">{children}</div>
    </aside>
  );
}
