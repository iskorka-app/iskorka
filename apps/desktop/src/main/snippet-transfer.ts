import { dialog } from 'electron';
import type { BrowserWindow } from 'electron';
import { readFile, rename, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';

import { isSnippetFields, parseSnippets, sameSnippetContent, sameSnippetName, snippetsText } from '../shared/snippets.ts';
import type { SnippetsExportResult, SnippetsImportResult, TakenNameChoice } from '../shared/snippets.ts';
import type { SnippetStore } from './snippet-store.ts';

// Export and import of snippets: all of them in one Markdown file, the same
// front matter and code block as a file of the snippets folder, one after
// another.

const MARKDOWN_FILTERS: Electron.FileFilter[] = [{ name: 'Markdown', extensions: ['md', 'markdown'] }];
const EXPORT_FILE_NAME = 'snippets.md';
/** Far above an export of thousands of snippets; a larger file is not read. */
const MAX_IMPORT_BYTES = 50_000_000;
/** Taken names listed in the question; the rest are counted. */
const NAMED_TAKEN = 5;
/** In the order of the question's buttons; Cancel is past the end. */
const TAKEN_NAME_CHOICES: readonly TakenNameChoice[] = ['keep-both', 'replace', 'skip'];

const errorMessage = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/** Writes every snippet to a file the user picks; null when they cancel. */
export async function exportSnippets(window: BrowserWindow | null, store: SnippetStore): Promise<SnippetsExportResult | null> {
  const snippets = await store.list();
  const options = { title: 'Export Snippets', defaultPath: EXPORT_FILE_NAME, filters: MARKDOWN_FILTERS } satisfies Electron.SaveDialogOptions;
  const { canceled, filePath } = window ? await dialog.showSaveDialog(window, options) : await dialog.showSaveDialog(options);
  if (canceled || !filePath) return null;
  try {
    // Through a temporary file, so a failed write leaves an older export whole.
    const temporary = `${filePath}.iskorka-${process.pid}.tmp`;
    await writeFile(temporary, snippetsText(snippets));
    await rename(temporary, filePath);
    return { ok: true, file: filePath, count: snippets.length };
  } catch (error) {
    return { ok: false, error: errorMessage(error) };
  }
}

/** Reads snippets from a file the user picks and asks what to do with names a different snippet has; null when they cancel. */
export async function importSnippets(window: BrowserWindow | null, store: SnippetStore): Promise<SnippetsImportResult | null> {
  const options = { title: 'Import Snippets', properties: ['openFile'], filters: MARKDOWN_FILTERS } satisfies Electron.OpenDialogOptions;
  const { canceled, filePaths } = window ? await dialog.showOpenDialog(window, options) : await dialog.showOpenDialog(options);
  const file = filePaths[0];
  if (canceled || !file) return null;
  const name = path.basename(file);
  let incoming;
  try {
    if ((await stat(file)).size > MAX_IMPORT_BYTES) return { ok: false, error: `${name} is too large to be an export of snippets` };
    incoming = parseSnippets(await readFile(file, 'utf8')).filter(isSnippetFields);
  } catch (error) {
    return { ok: false, error: errorMessage(error) };
  }
  if (incoming.length === 0) return { ok: false, error: `${name} has no snippets` };
  const known = await store.list();
  const taken = incoming.filter((snippet) => known.some((existing) => sameSnippetName(existing.name, snippet.name) && !sameSnippetContent(existing, snippet)));
  if (taken.length === 0) return store.import(incoming, 'skip');
  const named = taken
    .slice(0, NAMED_TAKEN)
    .map((snippet) => `“${snippet.name}”`)
    .join(', ');
  const more = taken.length > NAMED_TAKEN ? ` and ${taken.length - NAMED_TAKEN} more` : '';
  const question = {
    type: 'question',
    message: `${taken.length === 1 ? 'A different snippet is' : 'Different snippets are'} named ${named}${more} already.`,
    detail: 'Keep Both imports them under numbered names, Replace puts them in place of the snippets here, Skip leaves them out.',
    buttons: ['Keep Both', 'Replace', 'Skip', 'Cancel'],
    defaultId: 0,
    cancelId: 3,
  } satisfies Electron.MessageBoxOptions;
  const { response } = window ? await dialog.showMessageBox(window, question) : await dialog.showMessageBox(question);
  const choice = TAKEN_NAME_CHOICES[response];
  return choice ? store.import(incoming, choice) : null;
}
