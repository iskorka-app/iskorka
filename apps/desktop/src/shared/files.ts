// File tabs: opening and saving the files tabs are bound to. Main shows
// the dialogs and reads and writes the files; it writes only files the user
// picked in a dialog or that open tabs are bound to.

export const FILE_OPEN_CHANNEL = 'file:open';
export const FILE_SAVE_CHANNEL = 'file:save';
export const FILE_SAVE_AS_CHANNEL = 'file:save-as';

/** Longer code is refused, as the drafts store refuses it. */
export const MAX_FILE_LENGTH = 5_000_000;

export interface OpenedFile {
  path: string;
  code: string;
}

/** Closing with unsaved edits: the renderer asks per file tab, main shows the question. */
export const CONFIRM_UNSAVED_CHANNEL = 'file:confirm-unsaved';
/** Main → renderer: the window is about to close; the renderer answers on WINDOW_CLOSE_ANSWER_CHANNEL. */
export const WINDOW_BEFORE_CLOSE_CHANNEL = 'window:before-close';
export const WINDOW_CLOSE_ANSWER_CHANNEL = 'window:close-answer';

export type UnsavedChoice = 'save' | 'discard' | 'cancel';

/** External changes: the renderer names the files of its file tabs; main says what changed on disk. */
export const FILE_WATCH_CHANNEL = 'file:watch';
export const FILE_CHANGED_CHANNEL = 'file:changed';
export const FILE_REMOVED_CHANNEL = 'file:removed';
/** More file tabs than anyone opens; guards the watch channel. */
export const MAX_WATCHED_FILES = 1000;

/** Recent files: the list, its changes, and opening one of them. */
export const RECENT_FILES_CHANNEL = 'recent:list';
export const RECENT_FILES_CHANGED_CHANNEL = 'recent:changed';
export const RECENT_FILE_OPEN_CHANNEL = 'recent:open';
export const MAX_RECENT_FILES = 10;
/** Main → renderer: files to open as tabs, from File → Open Recent. */
export const FILES_OPENED_CHANNEL = 'file:opened';

/** Save As of a draft: its own folder's files may move next to the new file. */
export const DRAFT_FOLDER_MOVE_CHANNEL = 'draft:offer-folder-move';

export interface FolderMoveResult {
  moved: number;
  /** Left in the draft's folder: a file of the same name was there already. */
  skipped: string[];
}

/** What a save tells the renderer; the error is for the user (a full disk, a read-only file). */
export type SaveResult = { ok: true; path: string } | { ok: false; error: string } | { ok: false; canceled: true };
