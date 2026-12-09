import path from 'node:path';

import { MAX_PATH_LENGTH, isCodeFile } from '../shared/drafts.ts';
import { MAX_RECENT_FILES } from '../shared/files.ts';
import { readJsonOrSetAside, writeJsonAtomically } from './json-file.ts';

// Files opened or saved lately, newest first, for File → Open
// Recent and the Drafts panel. Kept in userData/recent-files.json; the
// system's own list of recent documents is left alone.

const RECENT_FILES_FILE = 'recent-files.json';

function parseRecentFiles(value: unknown): string[] {
  if (!Array.isArray(value)) throw new Error('recent files is not a list');
  return value.filter((file): file is string => typeof file === 'string' && file.length <= MAX_PATH_LENGTH && path.isAbsolute(file) && isCodeFile(file)).slice(0, MAX_RECENT_FILES);
}

export class RecentFiles {
  private readonly file: string;
  private files: string[];
  private readonly listeners = new Set<(files: readonly string[]) => void>();

  constructor(root: string) {
    this.file = path.join(root, RECENT_FILES_FILE);
    this.files = readJsonOrSetAside(this.file, parseRecentFiles) ?? [];
  }

  list(): readonly string[] {
    return this.files;
  }

  includes(file: string): boolean {
    return this.files.includes(file);
  }

  /** Puts a file first; one already in the list moves up. */
  add(file: string): void {
    this.replace([file, ...this.files.filter((known) => known !== file)].slice(0, MAX_RECENT_FILES));
  }

  remove(file: string): void {
    this.replace(this.files.filter((known) => known !== file));
  }

  clear(): void {
    this.replace([]);
  }

  onChange(listener: (files: readonly string[]) => void): void {
    this.listeners.add(listener);
  }

  private replace(files: string[]): void {
    if (files.length === this.files.length && files.every((file, index) => file === this.files[index])) return;
    this.files = files;
    writeJsonAtomically(this.file, files);
    for (const listener of this.listeners) listener(files);
  }
}
