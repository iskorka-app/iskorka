import { dialog } from 'electron';
import type { BrowserWindow } from 'electron';
import { chmodSync, readFileSync, realpathSync, renameSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { CODE_FILE_EXTENSIONS, ELIXIR_EXTENSIONS, GLEAM_EXTENSIONS, JAVASCRIPT_EXTENSIONS, TYPESCRIPT_EXTENSIONS, isCodeFile } from '../shared/drafts.ts';
import { noteWritten } from './file-watch.ts';
import { MAX_FILE_LENGTH } from '../shared/files.ts';
import type { OpenedFile, SaveResult } from '../shared/files.ts';

// The files of file tabs. The renderer never names a file to write on its
// own: main writes only files the user picked in a dialog in this session or
// that tabs restored from drafts.json are bound to.

const withoutDot = (extensions: readonly string[]): string[] => extensions.map((extension) => extension.slice(1));
const CODE_FILE_FILTERS: Electron.FileFilter[] = [
  { name: 'Code', extensions: withoutDot(CODE_FILE_EXTENSIONS) },
  { name: 'JavaScript and TypeScript', extensions: withoutDot([...TYPESCRIPT_EXTENSIONS, ...JAVASCRIPT_EXTENSIONS]) },
  { name: 'Elixir', extensions: withoutDot(ELIXIR_EXTENSIONS) },
  { name: 'Gleam', extensions: withoutDot(GLEAM_EXTENSIONS) },
];

const writableFiles = new Set<string>();

/** Lets the renderer save this file from now on. */
export function allowWriting(file: string): void {
  writableFiles.add(path.resolve(file));
}

export class CodeFileError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CodeFileError';
  }
}

export function readCodeFile(file: string): string {
  if (statSync(file).size > MAX_FILE_LENGTH) throw new CodeFileError(`${path.basename(file)} is larger than ${MAX_FILE_LENGTH / 1_000_000} MB`);
  return readFileSync(file, 'utf8');
}

/**
 * Writes through a temporary file and a rename, so a crash never leaves half
 * a file. A symlink is written through to its target, and an existing file
 * keeps its permissions.
 */
function writeCodeFile(file: string, code: string): void {
  let target = file;
  let mode: number | undefined;
  try {
    target = realpathSync(file);
    mode = statSync(target).mode;
  } catch (error) {
    // A new file: Save As to a name that does not exist yet.
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  const temporaryPath = `${target}.iskorka-${process.pid}.tmp`;
  // Known before the rename, so the watch does not take the app's own save for a change from outside.
  noteWritten(file, code);
  if (target !== file) noteWritten(target, code);
  writeFileSync(temporaryPath, code);
  if (mode !== undefined) chmodSync(temporaryPath, mode);
  renameSync(temporaryPath, target);
}

const failure = (error: unknown): SaveResult => ({ ok: false, error: error instanceof Error ? error.message : String(error) });

export function saveCodeFile(file: string, code: string): SaveResult {
  if (!writableFiles.has(path.resolve(file))) return { ok: false, error: `${path.basename(file)} was not opened or saved here` };
  try {
    writeCodeFile(file, code);
    return { ok: true, path: file };
  } catch (error) {
    return failure(error);
  }
}

export async function saveCodeFileAs(window: BrowserWindow | null, suggestedPath: string, code: string): Promise<SaveResult> {
  const options = { title: 'Save', defaultPath: suggestedPath, filters: CODE_FILE_FILTERS } satisfies Electron.SaveDialogOptions;
  const { canceled, filePath } = window ? await dialog.showSaveDialog(window, options) : await dialog.showSaveDialog(options);
  if (canceled || !filePath) return { ok: false, canceled: true };
  // A name typed without an extension takes the suggested one: the extension sets the language.
  const file = isCodeFile(filePath) ? filePath : `${filePath}${path.extname(suggestedPath) || '.ts'}`;
  try {
    writeCodeFile(file, code);
    allowWriting(file);
    return { ok: true, path: file };
  } catch (error) {
    return failure(error);
  }
}

/** The files the user picks, read; files that cannot be read are reported and left out. */
export async function openCodeFiles(window: BrowserWindow | null): Promise<OpenedFile[]> {
  const options = { title: 'Open', properties: ['openFile', 'multiSelections'], filters: CODE_FILE_FILTERS } satisfies Electron.OpenDialogOptions;
  const { canceled, filePaths } = window ? await dialog.showOpenDialog(window, options) : await dialog.showOpenDialog(options);
  if (canceled) return [];
  return filePaths.flatMap((file) => {
    try {
      const code = readCodeFile(file);
      allowWriting(file);
      return [{ path: file, code }];
    } catch (error) {
      console.error(`cannot open ${file}`, error);
      return [];
    }
  });
}
