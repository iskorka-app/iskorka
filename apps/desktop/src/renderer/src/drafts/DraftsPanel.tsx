import { FileText, FolderOpen, Undo2, X } from 'lucide-react';
import { useMemo, useState } from 'react';

import { draftTitle, fileNameOf, folderOf } from '../../../shared/drafts.ts';
import type { DraftsState, StoredDraft } from '../../../shared/drafts.ts';
import type { RunnerState } from '../engine/use-runner.ts';

const ICON_SIZE = 14;

interface DraftsPanelProps {
  state: DraftsState;
  runStatuses: Readonly<Record<string, RunnerState['status']>>;
  onActivate: (id: string) => void;
  onReopen: (id: string) => void;
  onChooseFolder: (id: string) => void;
  onResetFolder: (id: string) => void;
  /** Files opened or saved lately, newest first. */
  recentFiles: readonly string[];
  onOpenRecent: (file: string) => void;
}

const folderName = (folder: string): string => folder.split(/[\\/]/).filter(Boolean).at(-1) ?? folder;

function matches(draft: StoredDraft, query: string): boolean {
  if (!query) return true;
  const needle = query.toLowerCase();
  return draftTitle(draft).toLowerCase().includes(needle) || draft.code.toLowerCase().includes(needle);
}

// Every draft at a glance (side panel): open ones with their working folder,
// recently closed ones to bring back, and a search over titles and code.
export function DraftsPanel({ state, runStatuses, onActivate, onReopen, onChooseFolder, onResetFolder, recentFiles, onOpenRecent }: DraftsPanelProps) {
  const [query, setQuery] = useState('');
  const open = useMemo(() => state.open.filter((draft) => matches(draft, query.trim())), [state.open, query]);
  const closed = useMemo(() => state.closed.filter((draft) => matches(draft, query.trim())), [state.closed, query]);
  // Files open in a tab are in the list above already.
  const recent = useMemo(() => {
    const needle = query.trim().toLowerCase();
    const openFiles = new Set(state.open.flatMap((draft) => (draft.file ? [draft.file] : [])));
    return recentFiles.filter((file) => !openFiles.has(file) && (!needle || file.toLowerCase().includes(needle)));
  }, [recentFiles, state.open, query]);

  return (
    <div className="drafts-panel">
      <input className="panel-search" type="search" placeholder="Search drafts and code" value={query} data-testid="drafts-search" onChange={(event) => setQuery(event.target.value)} />
      <ul className="panel-list" aria-label="Open drafts">
        {open.map((draft) => (
          <li
            key={draft.id}
            className={draft.id === state.activeId ? 'panel-item panel-item-active' : 'panel-item'}
            data-testid="drafts-open-item"
            data-id={draft.id}
            data-status={runStatuses[draft.id] ?? 'idle'}
          >
            <button type="button" className="panel-item-title" onClick={() => onActivate(draft.id)}>
              {draftTitle(draft)}
            </button>
            <span className="panel-item-folder" title={draft.workingDirectory ?? (draft.file ? folderOf(draft.file) : "The draft's own folder")}>
              <span data-testid="draft-folder">
                {draft.workingDirectory ? folderName(draft.workingDirectory) : draft.file ? folderName(folderOf(draft.file)) : 'Draft folder'}
              </span>
              <button type="button" className="panel-icon-button" aria-label="Choose a working folder" data-testid="draft-folder-choose" onClick={() => onChooseFolder(draft.id)}>
                <FolderOpen size={ICON_SIZE} />
              </button>
              {draft.workingDirectory ? (
                <button
                  type="button"
                  className="panel-icon-button"
                  aria-label={draft.file ? "Use the file's folder" : "Use the draft's own folder"}
                  data-testid="draft-folder-reset"
                  onClick={() => onResetFolder(draft.id)}
                >
                  <X size={ICON_SIZE} />
                </button>
              ) : null}
            </span>
          </li>
        ))}
      </ul>
      {closed.length > 0 ? (
        <>
          <h3 className="panel-heading">Recently closed</h3>
          <ul className="panel-list" aria-label="Recently closed drafts">
            {closed.map((draft) => (
              <li key={draft.id} className="panel-item panel-item-closed" data-testid="drafts-closed-item" data-id={draft.id}>
                <button type="button" className="panel-item-title" title="Open it again" onClick={() => onReopen(draft.id)}>
                  <Undo2 size={ICON_SIZE} /> {draftTitle(draft)}
                </button>
              </li>
            ))}
          </ul>
        </>
      ) : null}
      {recent.length > 0 ? (
        <>
          <h3 className="panel-heading">Recent files</h3>
          <ul className="panel-list" aria-label="Recent files">
            {recent.map((file) => (
              <li key={file} className="panel-item panel-item-closed" data-testid="recent-file" data-path={file}>
                <button type="button" className="panel-item-title" title={file} onClick={() => onOpenRecent(file)}>
                  <FileText size={ICON_SIZE} /> {fileNameOf(file)}
                </button>
              </li>
            ))}
          </ul>
        </>
      ) : null}
      {open.length === 0 && closed.length === 0 && recent.length === 0 ? <p className="panel-note">Nothing matches.</p> : null}
    </div>
  );
}
