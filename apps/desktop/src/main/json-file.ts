import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';

/** Writes through a temporary file and a rename, so a crash never leaves half a file behind. */
export function writeJsonAtomically(file: string, value: unknown): void {
  mkdirSync(path.dirname(file), { recursive: true });
  const temporaryPath = `${file}.tmp`;
  writeFileSync(temporaryPath, JSON.stringify(value));
  renameSync(temporaryPath, file);
}

/**
 * Reads a JSON state file through `parse`; undefined when there is no file.
 * A file that does not parse or validate must not cost the user the app: it is
 * kept aside as `<file>.broken-<time>` for inspection, and undefined tells the
 * caller to start from defaults.
 */
export function readJsonOrSetAside<T>(file: string, parse: (value: unknown) => T): T | undefined {
  if (!existsSync(file)) return undefined;
  try {
    return parse(JSON.parse(readFileSync(file, 'utf8')));
  } catch (error) {
    console.error(`${path.basename(file)} is unreadable, starting fresh`, error);
    renameSync(file, `${file}.broken-${Date.now()}`);
    return undefined;
  }
}
