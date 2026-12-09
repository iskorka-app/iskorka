import { dialog } from 'electron';
import type { BrowserWindow } from 'electron';
import { cpSync, existsSync, readdirSync, renameSync, rmSync } from 'node:fs';
import path from 'node:path';

import type { FolderMoveResult } from '../shared/files.ts';

// Save As of a draft: the tab now runs in the file's folder,
// and what the draft's code wrote into the draft's own folder would stay
// behind. The app offers to move it next to the file; nothing is overwritten.

/** Shown in the question; the rest are counted. */
const NAMED_ENTRIES = 5;

function moveEntry(from: string, to: string): void {
  try {
    renameSync(from, to);
  } catch (error) {
    // Another disk: copy, then remove.
    if ((error as NodeJS.ErrnoException).code !== 'EXDEV') throw error;
    cpSync(from, to, { recursive: true, errorOnExist: true, force: false });
    rmSync(from, { recursive: true, force: true });
  }
}

/** Asks and moves; null when the folder is empty or missing, or the user keeps the files where they are. */
export async function offerDraftFolderMove(window: BrowserWindow | null, draftFolder: string, targetFolder: string): Promise<FolderMoveResult | null> {
  const entries = existsSync(draftFolder) ? readdirSync(draftFolder) : [];
  if (entries.length === 0) return null;
  const named = entries.slice(0, NAMED_ENTRIES).join(', ');
  const more = entries.length > NAMED_ENTRIES ? ` and ${entries.length - NAMED_ENTRIES} more` : '';
  const options = {
    type: 'question',
    message: `Move the files of the draft's folder to ${targetFolder}?`,
    detail: `The tab runs in the file's folder now. In the draft's folder: ${named}${more}. Files already in ${path.basename(targetFolder)} are not replaced.`,
    buttons: ['Move', "Don't Move"],
    defaultId: 0,
    cancelId: 1,
  } satisfies Electron.MessageBoxOptions;
  const { response } = window ? await dialog.showMessageBox(window, options) : await dialog.showMessageBox(options);
  if (response !== 0) return null;
  const result: FolderMoveResult = { moved: 0, skipped: [] };
  for (const entry of entries) {
    const destination = path.join(targetFolder, entry);
    if (existsSync(destination)) {
      result.skipped.push(entry);
      continue;
    }
    moveEntry(path.join(draftFolder, entry), destination);
    result.moved += 1;
  }
  return result;
}
