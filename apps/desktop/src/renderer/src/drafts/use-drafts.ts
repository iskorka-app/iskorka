import { useCallback, useEffect, useRef, useState } from 'react';

import { DEFAULT_ENVIRONMENT, MAX_RECENTLY_CLOSED, fileNameOf, isGleamEnvironment, isGleamFile, withOutputOrderToggled } from '../../../shared/drafts.ts';
import type { DraftsState, Environment, StoredDraft } from '../../../shared/drafts.ts';
import type { OutputOrder } from '../../../shared/settings.ts';
import type { OpenedFile } from '../../../shared/files.ts';

/** Saves wait for a pause in typing; pagehide saves the last change synchronously. */
const SAVE_DEBOUNCE_MS = 300;

export interface DraftsController {
  /** Null until the stored drafts are loaded. */
  state: DraftsState | null;
  /**
   * The state with the last edit, read now: `state` follows React's renders,
   * a keystroke behind when a save or a close comes right after typing.
   */
  current: () => DraftsState | null;
  create: () => void;
  /** A new active draft with this code and title (a snippet opened in a new tab). */
  createWith: (code: string, title: string) => void;
  close: (id: string) => void;
  reopen: () => void;
  /** Brings back one recently closed draft and makes it active. */
  reopenDraft: (id: string) => void;
  activate: (id: string) => void;
  rename: (id: string, title: string) => void;
  updateCode: (id: string, code: string) => void;
  /** Lines come normalized from the editor, which moves logpoints along with edits. */
  setLogpoints: (id: string, lines: number[]) => void;
  /** A chosen folder, or null for the draft's own one. */
  setWorkingDirectory: (id: string, folder: string | null) => void;
  setEnvironment: (id: string, environment: Environment) => void;
  /** Shows the tab's output in the other order; `defaultOrder` is the setting, which a tab without an order of its own follows. */
  toggleOutputOrder: (id: string, defaultOrder: OutputOrder) => void;
  /** Opens files as file tabs; a file already open in a tab only makes that tab active. */
  openFiles: (files: readonly OpenedFile[]) => void;
  /** The tab's code is in this file now (Save or Save As): the tab becomes, or stays, a file tab. */
  markSaved: (id: string, file: string, code: string) => void;
  /** A file tab whose code differs from its file; drafts never are, the app keeps their code. */
  isUnsaved: (draft: StoredDraft) => boolean;
  /** The file holds this code now (read from disk after a change outside the app). */
  markLoaded: (id: string, code: string) => void;
  /** The tab's file is gone (deleted or renamed): the tab becomes a draft named after it, with its code. */
  detachFile: (id: string) => void;
}

function newDraft(environment: Environment = DEFAULT_ENVIRONMENT): StoredDraft {
  const draft: StoredDraft = { id: crypto.randomUUID(), code: '' };
  if (environment !== DEFAULT_ENVIRONMENT) draft.environment = environment;
  return draft;
}

function closeDraft(state: DraftsState, id: string, newEnvironment: Environment): DraftsState {
  const index = state.open.findIndex((draft) => draft.id === id);
  const closing = state.open[index];
  if (!closing) return state;
  const remaining = state.open.filter((draft) => draft.id !== id);
  // Closing the last draft leaves a fresh empty one, so there is always a tab.
  const open = remaining.length > 0 ? remaining : [newDraft(newEnvironment)];
  const activeId = state.activeId === id ? (open[Math.min(index, open.length - 1)]?.id ?? null) : state.activeId;
  return { ...state, open, activeId, closed: [closing, ...state.closed].slice(0, MAX_RECENTLY_CLOSED) };
}

function updateDraft(state: DraftsState, id: string, change: (draft: StoredDraft) => StoredDraft): DraftsState {
  return { ...state, open: state.open.map((draft) => (draft.id === id ? change(draft) : draft)) };
}

/** `newDraftEnvironment` is where drafts created from now on run (a setting). */
export function useDrafts(newDraftEnvironment: Environment): DraftsController {
  const [state, setState] = useState<DraftsState | null>(null);
  /** A file tab's code as its file has it (last read or saved), by tab id. */
  const [savedCode, setSavedCode] = useState<Readonly<Record<string, string>>>({});
  const newEnvironmentRef = useRef(newDraftEnvironment);
  newEnvironmentRef.current = newDraftEnvironment;
  // The latest state, updated with each change rather than on React's next
  // render, so a save at any moment (pagehide included) sees the last edit.
  const stateRef = useRef<DraftsState | null>(null);
  const pendingSaveRef = useRef<DraftsState | null>(null);
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useEffect(() => {
    window.iskorka.loadDrafts().then(
      (loaded) => {
        stateRef.current = loaded;
        setState(loaded);
        setSavedCode(Object.fromEntries([...loaded.open, ...loaded.closed].flatMap((draft) => (draft.file ? [[draft.id, draft.code]] : []))));
      },
      (error: unknown) => console.error('cannot load drafts', error),
    );
  }, []);

  const takePendingSave = useCallback((): DraftsState | null => {
    clearTimeout(saveTimerRef.current);
    const pending = pendingSaveRef.current;
    pendingSaveRef.current = null;
    return pending;
  }, []);

  const flush = useCallback(() => {
    const pending = takePendingSave();
    if (pending) window.iskorka.saveDrafts(pending);
  }, [takePendingSave]);

  useEffect(() => {
    const flushNow = (): void => {
      const pending = takePendingSave();
      if (pending) window.iskorka.saveDraftsNow(pending);
    };
    window.addEventListener('pagehide', flushNow);
    return () => window.removeEventListener('pagehide', flushNow);
  }, [takePendingSave]);

  const change = useCallback(
    (update: (current: DraftsState) => DraftsState) => {
      const current = stateRef.current;
      if (!current) return;
      const next = update(current);
      stateRef.current = next;
      setState(next);
      pendingSaveRef.current = next;
      clearTimeout(saveTimerRef.current);
      saveTimerRef.current = setTimeout(flush, SAVE_DEBOUNCE_MS);
    },
    [flush],
  );

  return {
    state,
    current: useCallback(() => stateRef.current, []),
    create: useCallback(() => {
      const draft = newDraft(newEnvironmentRef.current);
      change((current) => ({ ...current, open: [...current.open, draft], activeId: draft.id }));
    }, [change]),
    createWith: useCallback(
      (code: string, title: string) => {
        const draft: StoredDraft = { ...newDraft(newEnvironmentRef.current), code, title };
        change((current) => ({ ...current, open: [...current.open, draft], activeId: draft.id }));
      },
      [change],
    ),
    close: useCallback((id: string) => change((current) => closeDraft(current, id, newEnvironmentRef.current)), [change]),
    reopen: useCallback(
      () =>
        change((current) => {
          const [draft, ...closed] = current.closed;
          return draft ? { open: [...current.open, draft], activeId: draft.id, closed } : current;
        }),
      [change],
    ),
    reopenDraft: useCallback(
      (id: string) =>
        change((current) => {
          const draft = current.closed.find((closed) => closed.id === id);
          return draft ? { open: [...current.open, draft], activeId: draft.id, closed: current.closed.filter((closed) => closed.id !== id) } : current;
        }),
      [change],
    ),
    activate: useCallback((id: string) => change((current) => ({ ...current, activeId: id })), [change]),
    rename: useCallback(
      (id: string, title: string) =>
        change((current) =>
          updateDraft(current, id, (draft) => {
            const trimmed = title.trim();
            const { title: _previous, ...rest } = draft;
            return trimmed ? { ...rest, title: trimmed } : rest;
          }),
        ),
      [change],
    ),
    updateCode: useCallback((id: string, code: string) => change((current) => updateDraft(current, id, (draft) => ({ ...draft, code }))), [change]),
    setLogpoints: useCallback(
      (id: string, lines: number[]) =>
        change((current) =>
          updateDraft(current, id, (draft) => {
            const { logpoints: _previous, ...rest } = draft;
            return lines.length > 0 ? { ...rest, logpoints: lines } : rest;
          }),
        ),
      [change],
    ),
    setWorkingDirectory: useCallback(
      (id: string, folder: string | null) =>
        change((current) =>
          updateDraft(current, id, (draft) => {
            const { workingDirectory: _previous, ...rest } = draft;
            return folder ? { ...rest, workingDirectory: folder } : rest;
          }),
        ),
      [change],
    ),
    openFiles: useCallback(
      (files: readonly OpenedFile[]) => {
        const opened: Array<[string, string]> = [];
        change((current) => {
          let { open, activeId } = current;
          for (const { path, code } of files) {
            const existing = open.find((draft) => draft.file === path);
            if (existing) {
              activeId = existing.id;
              continue;
            }
            // A Gleam file runs on the Gleam target chosen last; JavaScript before any.
            const environment = isGleamFile(path) && current.gleamEnvironment ? current.gleamEnvironment : newEnvironmentRef.current;
            const draft: StoredDraft = { ...newDraft(environment), code, file: path };
            opened.push([draft.id, code]);
            open = [...open, draft];
            activeId = draft.id;
          }
          return { ...current, open, activeId };
        });
        if (opened.length > 0) setSavedCode((current) => ({ ...current, ...Object.fromEntries(opened) }));
      },
      [change],
    ),
    markSaved: useCallback(
      (id: string, file: string, code: string) => {
        // The file names the tab now; a title given to the draft no longer applies.
        change((current) =>
          updateDraft(current, id, (draft) => {
            const { title: _title, ...rest } = draft;
            return { ...rest, file };
          }),
        );
        setSavedCode((current) => ({ ...current, [id]: code }));
      },
      [change],
    ),
    isUnsaved: useCallback((draft: StoredDraft) => draft.file !== undefined && savedCode[draft.id] !== draft.code, [savedCode]),
    markLoaded: useCallback((id: string, code: string) => setSavedCode((current) => ({ ...current, [id]: code })), []),
    detachFile: useCallback(
      (id: string) =>
        change((current) =>
          updateDraft(current, id, (draft) => {
            if (!draft.file) return draft;
            const { file, ...rest } = draft;
            return { ...rest, title: fileNameOf(file) };
          }),
        ),
      [change],
    ),
    toggleOutputOrder: useCallback(
      (id: string, defaultOrder: OutputOrder) => change((current) => updateDraft(current, id, (draft) => withOutputOrderToggled(draft, defaultOrder))),
      [change],
    ),
    setEnvironment: useCallback(
      (id: string, environment: Environment) =>
        change((current) => {
          const changed = updateDraft(current, id, (draft) => {
            const { environment: _previous, ...rest } = draft;
            return environment === DEFAULT_ENVIRONMENT ? rest : { ...rest, environment };
          });
          return isGleamEnvironment(environment) ? { ...changed, gleamEnvironment: environment } : changed;
        }),
      [change],
    ),
  };
}
