import type { WebContents } from 'electron';
import { existsSync, readFileSync, watch } from 'node:fs';
import type { FSWatcher } from 'node:fs';
import path from 'node:path';

import { FILE_CHANGED_CHANNEL, FILE_REMOVED_CHANNEL } from '../shared/files.ts';

// Files of open file tabs, watched for changes made outside the app. Their
// folders are watched rather than the files: editors often save by writing a
// new file and renaming it over the old one, which a watch on the old file
// would not see. What the app itself read or wrote is known, so its own saves
// are not taken for changes from outside.

/** Several events come for one save (a temporary file, a rename); the file is read once they settle. */
const SETTLE_MS = 50;

interface WatchedFolder {
  watcher: FSWatcher;
  /** File names in the folder, by the contents that watch them. */
  files: Set<string>;
}

const folders = new Map<string, WatchedFolder>();
/** Content of each watched file as the app last read or wrote it. */
const known = new Map<string, string>();
/** Which page shows which files. */
const watchersOf = new Map<WebContents, Set<string>>();
const pending = new Map<string, ReturnType<typeof setTimeout>>();

/** The app wrote this file (Save, Save As): what it holds now is not a change from outside. */
export function noteWritten(file: string, code: string): void {
  if (known.has(path.resolve(file))) known.set(path.resolve(file), code);
}

function readOrUndefined(file: string): string | undefined {
  try {
    return readFileSync(file, 'utf8');
  } catch {
    // Gone, or unreadable for now: the check after the next event decides.
    return undefined;
  }
}

function check(file: string): void {
  pending.delete(file);
  const pages = [...watchersOf].filter(([, files]) => files.has(file)).map(([contents]) => contents);
  if (pages.length === 0) return;
  if (!existsSync(file)) {
    known.delete(file);
    for (const contents of pages) if (!contents.isDestroyed()) contents.send(FILE_REMOVED_CHANNEL, file);
    return;
  }
  const code = readOrUndefined(file);
  if (code === undefined || code === known.get(file)) return;
  known.set(file, code);
  for (const contents of pages) if (!contents.isDestroyed()) contents.send(FILE_CHANGED_CHANNEL, file, code);
}

function schedule(file: string): void {
  clearTimeout(pending.get(file));
  pending.set(file, setTimeout(() => check(file), SETTLE_MS));
}

function watchFolder(folder: string): WatchedFolder | undefined {
  const existing = folders.get(folder);
  if (existing) return existing;
  try {
    const entry: WatchedFolder = { files: new Set(), watcher: watch(folder) };
    entry.watcher.on('change', (_event, name) => {
      // Some platforms do not say which file changed: then every watched file of the folder is checked.
      const names = typeof name === 'string' && name.length > 0 ? [path.basename(name)] : [...entry.files];
      for (const changed of names) if (entry.files.has(changed)) schedule(path.join(folder, changed));
    });
    entry.watcher.on('error', (error) => console.warn(`stopped watching ${folder}`, error));
    folders.set(folder, entry);
    return entry;
  } catch (error) {
    console.warn(`cannot watch ${folder}`, error);
    return undefined;
  }
}

function forgetUnwatched(): void {
  const stillWatched = new Set([...watchersOf.values()].flatMap((files) => [...files]));
  // Deleting entries while iterating a Map or a Set is safe: they are not visited again.
  for (const file of known.keys()) if (!stillWatched.has(file)) known.delete(file);
  for (const [folder, entry] of folders) {
    for (const name of entry.files) if (!stillWatched.has(path.join(folder, name))) entry.files.delete(name);
    if (entry.files.size > 0) continue;
    entry.watcher.close();
    folders.delete(folder);
  }
}

/** The files a page has open now; the rest it had are no longer watched for it. */
export function watchFilesOf(contents: WebContents, files: readonly string[]): void {
  if (!watchersOf.has(contents)) contents.once('destroyed', () => unwatchAllOf(contents));
  const resolved = new Set(files.map((file) => path.resolve(file)));
  watchersOf.set(contents, resolved);
  for (const file of resolved) {
    const entry = watchFolder(path.dirname(file));
    if (!entry) continue;
    entry.files.add(path.basename(file));
    if (!known.has(file)) {
      const code = readOrUndefined(file);
      if (code !== undefined) known.set(file, code);
    }
  }
  forgetUnwatched();
}

function unwatchAllOf(contents: WebContents): void {
  watchersOf.delete(contents);
  forgetUnwatched();
}
