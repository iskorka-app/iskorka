import { useState } from 'react';
import type { KeyboardEvent } from 'react';

import { ENVIRONMENT_LABELS, draftTitle, environmentOf, folderOf } from '../../../shared/drafts.ts';
import type { StoredDraft } from '../../../shared/drafts.ts';
import type { RunnerState } from '../engine/use-runner.ts';

interface TabBarProps {
  drafts: StoredDraft[];
  activeId: string | null;
  runStatuses: Readonly<Record<string, RunnerState['status']>>;
  /** A file tab with edits its file does not have yet. */
  isUnsaved: (draft: StoredDraft) => boolean;
  onActivate: (id: string) => void;
  onClose: (id: string) => void;
  onCreate: () => void;
  onRename: (id: string, title: string) => void;
}

interface TabProps {
  draft: StoredDraft;
  active: boolean;
  runStatus: RunnerState['status'] | undefined;
  unsaved: boolean;
  onActivate: () => void;
  onClose: () => void;
  onRename: (title: string) => void;
}

function Tab({ draft, active, runStatus, unsaved, onActivate, onClose, onRename }: TabProps) {
  const [editing, setEditing] = useState(false);
  const title = draftTitle(draft);

  const finish = (value: string | null): void => {
    setEditing(false);
    if (value !== null) onRename(value);
  };
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>): void => {
    if (event.key === 'Enter') finish(event.currentTarget.value);
    if (event.key === 'Escape') finish(null);
  };

  return (
    <div
      className={active ? 'tab tab-active' : 'tab'}
      data-testid="draft-tab"
      data-active={active}
      data-status={runStatus ?? 'idle'}
      data-unsaved={unsaved}
      role="tab"
      aria-selected={active}
    >
      {/* The run status: an accent dot while the draft runs, a red one after a failure. */}
      <span className="tab-status" aria-hidden="true" />
      {editing ? (
        <input
          className="tab-rename"
          data-testid="draft-rename"
          defaultValue={draft.title ?? ''}
          placeholder={title}
          autoFocus
          onKeyDown={onKeyDown}
          onBlur={(event) => finish(event.currentTarget.value)}
        />
      ) : (
        <button
          type="button"
          className="tab-title"
          data-testid="draft-title"
          onClick={onActivate}
          // A file tab is named by its file; only a draft can be renamed here.
          onDoubleClick={() => setEditing(draft.file === undefined)}
          title={
            draft.file
              ? `${draft.file}${unsaved ? ' (unsaved)' : ''}\n${ENVIRONMENT_LABELS[environmentOf(draft)]}, in ${draft.workingDirectory ?? folderOf(draft.file)}`
              : `${title}\n${ENVIRONMENT_LABELS[environmentOf(draft)]}, ${draft.workingDirectory ?? "in the draft's own folder"}\nDouble-click to rename`
          }
        >
          {title}
        </button>
      )}
      {/* Unsaved: a dot where the close button is, the button on hover (as editors do). */}
      <button type="button" className="tab-close" data-testid="close-draft" aria-label={`Close ${title}`} onClick={onClose}>
        <span className="tab-close-icon">×</span>
        {unsaved ? <span className="tab-unsaved" data-testid="tab-unsaved" aria-label="Unsaved" /> : null}
      </button>
    </div>
  );
}

export function TabBar({ drafts, activeId, runStatuses, isUnsaved, onActivate, onClose, onCreate, onRename }: TabBarProps) {
  return (
    <nav className="tab-bar" role="tablist">
      {drafts.map((draft) => (
        <Tab
          key={draft.id}
          draft={draft}
          active={draft.id === activeId}
          runStatus={runStatuses[draft.id]}
          unsaved={isUnsaved(draft)}
          onActivate={() => onActivate(draft.id)}
          onClose={() => onClose(draft.id)}
          onRename={(title) => onRename(draft.id, title)}
        />
      ))}
      <button type="button" className="tab-new" data-testid="new-draft" aria-label="New draft" onClick={onCreate}>
        +
      </button>
    </nav>
  );
}
