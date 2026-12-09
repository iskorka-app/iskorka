import { constants, watch } from 'node:fs';
import type { FSWatcher } from 'node:fs';
import { copyFile, link, mkdir, readFile, readdir, rename, rm, stat, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';

import { MAX_SNIPPET_BODY_LENGTH, MAX_SNIPPET_NAME_LENGTH, SNIPPET_FILE_EXTENSION, parseSnippet, sameSnippetContent, sameSnippetName, snippetSlug, snippetText } from '../shared/snippets.ts';
import type { Snippet, SnippetFields, SnippetsImportResult, SnippetsResult, TakenNameChoice } from '../shared/snippets.ts';

// The snippets folder: one Markdown file per snippet, readable in any editor
// whatever the body's language. Main is the only one that reads and writes it;
// the renderer gets the whole list after every change, made here or outside
// the app (the folder is watched). Writes go through a temporary file, and a
// new file never replaces one that is there: a name already taken gets a
// numbered file name instead.

/** Room for the front matter around the largest body. */
const MAX_SNIPPET_FILE_BYTES = MAX_SNIPPET_BODY_LENGTH + 10_000;
/** More snippets of one slug than anyone makes. */
const MAX_SLUG_SUFFIX = 1000;
/** Changes from elsewhere come in bursts (a git checkout, a sync); one re-read once they settle. */
const WATCH_SETTLE_MS = 100;

/** A file name the renderer may name: a Markdown file right in the folder. */
export function isSnippetId(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length <= 255 &&
    value.endsWith(SNIPPET_FILE_EXTENSION) &&
    !value.startsWith('.') &&
    path.basename(value) === value &&
    !value.includes('\\')
  );
}

/**
 * Puts a written file under a name that must be free: link fails when it is
 * taken, where rename would replace the file. A folder without hard links
 * (exFAT, some network shares) gets an exclusive copy instead.
 */
async function placeExclusively(written: string, target: string): Promise<void> {
  try {
    await link(written, target);
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    if (code !== 'EPERM' && code !== 'ENOTSUP' && code !== 'ENOSYS') throw error;
    await copyFile(written, target, constants.COPYFILE_EXCL);
  }
}

const errorMessage = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/** `Sum (2)`, `Sum (3)`…: the first name no snippet has. */
function freeName(name: string, taken: readonly Snippet[]): string {
  for (let number = 2; ; number += 1) {
    const suffix = ` (${number})`;
    const candidate = `${name.slice(0, MAX_SNIPPET_NAME_LENGTH - suffix.length).trimEnd()}${suffix}`;
    if (!taken.some((snippet) => sameSnippetName(snippet.name, candidate))) return candidate;
  }
}

export class SnippetStore {
  private readonly listeners = new Set<(snippets: Snippet[]) => void>();
  /** Changes run one at a time, so two of them never pick the same file name. */
  private queue: Promise<unknown> = Promise.resolve();
  private folder: string;
  private watching = false;
  private watcher: FSWatcher | null = null;
  private settleTimer: ReturnType<typeof setTimeout> | null = null;
  /** The list listeners heard last: a re-read that finds nothing new stays quiet. */
  private lastSent: string | null = null;

  constructor(folder: string) {
    this.folder = folder;
  }

  /** Another folder brings its own snippets; those of the old one stay where they are. */
  setFolder(folder: string): Promise<void> {
    return this.enqueue(async () => {
      if (folder === this.folder) return;
      this.stopWatcher();
      this.folder = folder;
      if (this.watching) this.startWatcher();
      this.notify(await this.list());
    });
  }

  /** Follows changes made outside the app: another editor, git, a sync service. */
  watch(): void {
    this.watching = true;
    this.startWatcher();
  }

  close(): void {
    this.watching = false;
    this.stopWatcher();
    if (this.settleTimer) clearTimeout(this.settleTimer);
    this.settleTimer = null;
  }

  /** Every snippet in the folder, by name; files that do not read as snippets are left out. */
  async list(): Promise<Snippet[]> {
    let names: string[];
    try {
      names = await readdir(this.folder);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw error;
    }
    const snippets = await Promise.all(names.filter(isSnippetId).map((id) => this.read(id)));
    return snippets.filter((snippet): snippet is Snippet => snippet !== null).sort((a, b) => a.name.localeCompare(b.name));
  }

  create(fields: SnippetFields): Promise<SnippetsResult> {
    return this.change(async (snippets) => {
      if (snippets.some((snippet) => sameSnippetName(snippet.name, fields.name))) return `There is a snippet named “${fields.name}” already`;
      await this.writeNew(snippetSlug(fields.name), snippetText(fields));
      return null;
    });
  }

  /** Renames a snippet and changes its description; its file follows the new name. */
  update(id: string, name: string, description: string): Promise<SnippetsResult> {
    return this.change(async (snippets) => {
      const snippet = snippets.find((candidate) => candidate.id === id);
      if (!snippet) return 'The snippet is no longer in the snippets folder';
      if (snippets.some((other) => other.id !== id && sameSnippetName(other.name, name))) return `There is a snippet named “${name}” already`;
      const text = snippetText({ ...snippet, name, description });
      const slug = snippetSlug(name);
      if (new RegExp(`^${slug}(-\\d+)?\\${SNIPPET_FILE_EXTENSION}$`).test(id)) {
        await this.writeOver(id, text);
      } else {
        await this.writeNew(slug, text);
        await rm(path.join(this.folder, id), { force: true });
      }
      return null;
    });
  }

  /** Adds snippets read from an export; `whenTaken` settles a name a different snippet has. */
  import(fields: readonly SnippetFields[], whenTaken: TakenNameChoice): Promise<SnippetsImportResult> {
    return this.enqueue(async (): Promise<SnippetsImportResult> => {
      try {
        const known = await this.list();
        let imported = 0;
        let replaced = 0;
        let skipped = 0;
        for (const incoming of fields) {
          const existing = known.find((snippet) => sameSnippetName(snippet.name, incoming.name));
          if (existing && (sameSnippetContent(existing, incoming) || whenTaken === 'skip')) {
            skipped += 1;
          } else if (existing && whenTaken === 'replace') {
            // The existing name stays, in its case.
            Object.assign(existing, { ...incoming, name: existing.name });
            await this.writeOver(existing.id, snippetText(existing));
            replaced += 1;
          } else {
            const name = existing ? freeName(incoming.name, known) : incoming.name;
            const id = await this.writeNew(snippetSlug(name), snippetText({ ...incoming, name }));
            known.push({ ...incoming, name, id });
            imported += 1;
          }
        }
        this.notify(await this.list());
        return { ok: true, imported, replaced, skipped };
      } catch (error) {
        return { ok: false, error: errorMessage(error) };
      }
    });
  }

  remove(id: string): Promise<SnippetsResult> {
    return this.change(async () => {
      await rm(path.join(this.folder, id), { force: true });
      return null;
    });
  }

  onChange(listener: (snippets: Snippet[]) => void): void {
    this.listeners.add(listener);
  }

  private async read(id: string): Promise<Snippet | null> {
    const file = path.join(this.folder, id);
    try {
      const { size } = await stat(file);
      if (size > MAX_SNIPPET_FILE_BYTES) {
        console.warn(`snippet file ${id} is too large; left out`);
        return null;
      }
      const fields = parseSnippet(await readFile(file, 'utf8'));
      if (!fields) console.warn(`snippet file ${id} has no name or no code block; left out`);
      return fields ? { id, ...fields } : null;
    } catch (error) {
      console.warn(`cannot read snippet file ${id}`, error);
      return null;
    }
  }

  /** Runs a task after the ones before it, whatever became of them. */
  private enqueue<T>(task: () => Promise<T>): Promise<T> {
    const result = this.queue.then(task, task);
    this.queue = result.catch(() => undefined);
    return result;
  }

  /** Runs a change in turn; a string it returns is why it was refused. */
  private change(apply: (snippets: Snippet[]) => Promise<string | null>): Promise<SnippetsResult> {
    return this.enqueue(async (): Promise<SnippetsResult> => {
      try {
        const refusal = await apply(await this.list());
        if (refusal) return { ok: false, error: refusal };
        const snippets = await this.list();
        this.notify(snippets);
        return { ok: true, snippets };
      } catch (error) {
        return { ok: false, error: errorMessage(error) };
      }
    });
  }

  private notify(snippets: Snippet[]): void {
    const sent = JSON.stringify(snippets);
    if (sent === this.lastSent) return;
    this.lastSent = sent;
    for (const listener of this.listeners) listener(snippets);
  }

  private startWatcher(): void {
    if (this.watcher) return;
    try {
      const watcher = watch(this.folder, () => this.scheduleRefresh());
      // The folder went away (deleted, unmounted): its snippets with it.
      watcher.on('error', () => {
        this.stopWatcher();
        this.scheduleRefresh();
      });
      this.watcher = watcher;
    } catch (error) {
      // No folder yet: the first snippet made here creates it, and the watch starts then.
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') console.warn(`cannot watch the snippets folder ${this.folder}`, error);
    }
  }

  private stopWatcher(): void {
    this.watcher?.close();
    this.watcher = null;
  }

  private scheduleRefresh(): void {
    if (this.settleTimer) clearTimeout(this.settleTimer);
    this.settleTimer = setTimeout(() => {
      this.settleTimer = null;
      void this.enqueue(async () => this.notify(await this.list())).catch((error: unknown) => console.warn('cannot read the snippets folder', error));
    }, WATCH_SETTLE_MS);
  }

  private temporaryFile(): string {
    return path.join(this.folder, `.snippet-${process.pid}-${Date.now()}.tmp`);
  }

  /** A new file `slug.md`, or `slug-2.md` and so on if that is taken; never over an existing one. Answers its name. */
  private async writeNew(slug: string, text: string): Promise<string> {
    await mkdir(this.folder, { recursive: true });
    if (this.watching) this.startWatcher();
    const temporary = this.temporaryFile();
    await writeFile(temporary, text);
    try {
      for (let suffix = 1; suffix <= MAX_SLUG_SUFFIX; suffix += 1) {
        const id = `${slug}${suffix > 1 ? `-${suffix}` : ''}${SNIPPET_FILE_EXTENSION}`;
        try {
          await placeExclusively(temporary, path.join(this.folder, id));
          return id;
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
        }
      }
      throw new Error(`too many snippets named like “${slug}”`);
    } finally {
      await unlink(temporary);
    }
  }

  private async writeOver(id: string, text: string): Promise<void> {
    const temporary = this.temporaryFile();
    await writeFile(temporary, text);
    await rename(temporary, path.join(this.folder, id));
  }
}
