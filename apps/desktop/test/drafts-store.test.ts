import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { DraftsStore, InvalidDraftsStateError, parseDraftsState } from '../src/main/drafts-store.ts';
import { MAX_RECENTLY_CLOSED, UNTITLED, draftTitle, folderOf, languageOf, suggestedFileName } from '../src/shared/drafts.ts';
import type { DraftsState } from '../src/shared/drafts.ts';

let root: string | undefined;

function newRoot(): string {
  root = mkdtempSync(path.join(os.tmpdir(), 'iskorka-drafts-'));
  return root;
}

afterEach(() => {
  if (root) rmSync(root, { recursive: true, force: true });
  root = undefined;
});

const draft = (id: string, code = '') => ({ id, code });

describe('DraftsStore', () => {
  it('should start with one empty draft when nothing is stored', () => {
    const state = new DraftsStore(newRoot()).load();
    expect(state.open).toHaveLength(1);
    expect(state.open[0]?.code).toBe('');
    expect(state.activeId).toBe(state.open[0]?.id);
    expect(state.closed).toEqual([]);
  });

  it('should restore drafts, the active one and renamed titles after a save', () => {
    const store = new DraftsStore(newRoot());
    const state: DraftsState = { open: [draft('a', '1 + 2'), { id: 'b', code: 'x', title: 'Mine' }], activeId: 'b', closed: [draft('c', 'old')] };
    store.save(state);
    expect(new DraftsStore(root as string).load()).toEqual(state);
  });

  it('should create a working directory on first use', () => {
    const store = new DraftsStore(newRoot());
    const directory = store.workingDirectory('a');
    expect(existsSync(directory)).toBe(true);
    expect(directory).toBe(path.join(root as string, 'drafts', 'a'));
  });

  it('should delete the working directory of a draft that left the recently closed list', () => {
    const store = new DraftsStore(newRoot());
    store.load();
    const kept = store.workingDirectory('kept');
    const forgotten = store.workingDirectory('forgotten');
    writeFileSync(path.join(forgotten, 'out.json'), '{}');
    store.save({ open: [draft('kept')], activeId: 'kept', closed: [draft('forgotten')] });
    store.save({ open: [draft('kept')], activeId: 'kept', closed: [] });
    expect(existsSync(kept)).toBe(true);
    expect(existsSync(forgotten)).toBe(false);
  });

  it('should keep the folders of unknown drafts after a broken drafts.json', () => {
    const store = new DraftsStore(newRoot());
    const lost = store.workingDirectory('lost');
    writeFileSync(path.join(lost, 'notes.txt'), 'written by the user code');
    writeFileSync(path.join(root as string, 'drafts.json'), '{ broken');
    const fresh = store.load();
    store.save(fresh);
    expect(readFileSync(path.join(lost, 'notes.txt'), 'utf8')).toBe('written by the user code');
  });

  it('should keep working directories of recently closed drafts', () => {
    const store = new DraftsStore(newRoot());
    const closed = store.workingDirectory('closed');
    store.save({ open: [draft('open')], activeId: 'open', closed: [draft('closed')] });
    expect(existsSync(closed)).toBe(true);
  });

  it('should never touch folders that are not draft working directories', () => {
    const store = new DraftsStore(newRoot());
    const foreign = path.join(root as string, 'drafts', 'Not A Draft');
    mkdirSync(foreign, { recursive: true });
    store.save({ open: [draft('a')], activeId: 'a', closed: [] });
    expect(readdirSync(path.join(root as string, 'drafts'))).toContain('Not A Draft');
  });

  it('should keep a file tab as its path and read its code from the file', () => {
    const store = new DraftsStore(newRoot());
    const file = path.join(root as string, 'script.ts');
    writeFileSync(file, 'const fromDisk = 1');
    store.save({ open: [{ id: 'a', code: 'edited, not saved', file }], activeId: 'a', closed: [] });
    expect(JSON.parse(readFileSync(path.join(root as string, 'drafts.json'), 'utf8')).open).toEqual([{ id: 'a', code: '', file }]);
    expect(new DraftsStore(root as string).load().open).toEqual([{ id: 'a', code: 'const fromDisk = 1', file }]);
  });

  it('should turn a file tab whose file is gone into a draft named after it', () => {
    const store = new DraftsStore(newRoot());
    store.save({ open: [{ id: 'a', code: '', file: path.join(root as string, 'gone.ts') }], activeId: 'a', closed: [] });
    expect(new DraftsStore(root as string).load().open).toEqual([{ id: 'a', code: '', title: 'gone.ts' }]);
  });

  it('should start fresh and keep a broken state file aside', () => {
    const store = new DraftsStore(newRoot());
    writeFileSync(path.join(root as string, 'drafts.json'), '{ not json');
    expect(store.load().open).toHaveLength(1);
    expect(readdirSync(root as string).some((name) => name.startsWith('drafts.json.broken-'))).toBe(true);
  });
});

describe('parseDraftsState', () => {
  it('should reject a draft id that could escape the drafts folder', () => {
    expect(() => parseDraftsState({ open: [draft('../etc')], activeId: null, closed: [] })).toThrow(InvalidDraftsStateError);
  });

  it('should keep only the most recent closed drafts', () => {
    const closed = Array.from({ length: MAX_RECENTLY_CLOSED + 3 }, (_, index) => draft(`c${index}`));
    expect(parseDraftsState({ open: [draft('a')], activeId: 'a', closed }).closed).toHaveLength(MAX_RECENTLY_CLOSED);
  });

  it('should keep logpoints sorted and unique and drop an empty list', () => {
    const state = parseDraftsState({ open: [{ id: 'a', code: '', logpoints: [3, 1, 3] }, { id: 'b', code: '', logpoints: [] }], activeId: 'a', closed: [] });
    expect(state.open).toEqual([{ id: 'a', code: '', logpoints: [1, 3] }, { id: 'b', code: '' }]);
  });

  it('should reject logpoints that are not positive line numbers', () => {
    expect(() => parseDraftsState({ open: [{ id: 'a', code: '', logpoints: [0] }], activeId: 'a', closed: [] })).toThrow(InvalidDraftsStateError);
    expect(() => parseDraftsState({ open: [{ id: 'a', code: '', logpoints: ['2'] }], activeId: 'a', closed: [] })).toThrow(InvalidDraftsStateError);
  });

  it('should accept a file tab only for an absolute path to a code file', () => {
    const tab = (file: string) => ({ open: [{ id: 'a', code: '', file }], activeId: 'a', closed: [] });
    expect(parseDraftsState(tab('/work/app.jsx')).open[0]?.file).toBe('/work/app.jsx');
    expect(() => parseDraftsState(tab('app.ts'))).toThrow(InvalidDraftsStateError);
    expect(() => parseDraftsState(tab('/etc/passwd'))).toThrow(InvalidDraftsStateError);
  });

  it('should keep a chosen working folder only as an absolute path', () => {
    const folder = path.join(os.tmpdir(), 'project');
    expect(parseDraftsState({ open: [{ id: 'a', code: '', workingDirectory: folder }], activeId: 'a', closed: [] }).open[0]).toEqual({ id: 'a', code: '', workingDirectory: folder });
    expect(() => parseDraftsState({ open: [{ id: 'a', code: '', workingDirectory: 'relative/folder' }], activeId: 'a', closed: [] })).toThrow(InvalidDraftsStateError);
  });

  it('should keep the environment of open and closed drafts and leave Node out', () => {
    const state = parseDraftsState({
      open: [
        { id: 'a', code: '', environment: 'browser' },
        { id: 'b', code: '', environment: 'node' },
      ],
      activeId: 'a',
      closed: [{ id: 'c', code: '', environment: 'browser-node' }],
    });
    expect(state.open).toEqual([{ id: 'a', code: '', environment: 'browser' }, { id: 'b', code: '' }]);
    expect(state.closed).toEqual([{ id: 'c', code: '', environment: 'browser-node' }]);
  });

  it('should open a draft with an environment this version does not know in Node', () => {
    // A newer version (another engine) may have written it; the draft itself must survive.
    const state = parseDraftsState({ open: [{ id: 'a', code: '1', environment: 'ocaml-wasm' }], activeId: 'a', closed: [] });
    expect(state.open).toEqual([{ id: 'a', code: '1' }]);
  });

  // Gleam on the BEAM, decision 4: a `.gleam` file opens on the Gleam target chosen last.
  it('should keep the Gleam target chosen last, and drop one it does not know', () => {
    const base = { open: [draft('a')], activeId: 'a', closed: [] };
    expect(parseDraftsState({ ...base, gleamEnvironment: 'gleam-beam' }).gleamEnvironment).toBe('gleam-beam');
    expect(parseDraftsState({ ...base, gleamEnvironment: 'node' })).not.toHaveProperty('gleamEnvironment');
  });

  it('should keep a draft that runs on the BEAM', () => {
    const state = parseDraftsState({ open: [{ id: 'a', code: ':ok', environment: 'beam' }], activeId: 'a', closed: [] });
    expect(state.open).toEqual([{ id: 'a', code: ':ok', environment: 'beam' }]);
  });

  it('should fall back to the first open draft when the active id is unknown', () => {
    expect(parseDraftsState({ open: [draft('a'), draft('b')], activeId: 'zzz', closed: [] }).activeId).toBe('a');
  });
});

describe('draftTitle', () => {
  it('should use the first non-empty line, shortened', () => {
    expect(draftTitle(draft('a', '\n  const total = items.reduce((sum, item) => sum + item, 0)\n'))).toBe('const total = items.reduce((s…');
  });

  it('should prefer a renamed title and fall back to Untitled', () => {
    expect(draftTitle({ id: 'a', code: '1', title: 'Mine' })).toBe('Mine');
    expect(draftTitle(draft('a', '   \n'))).toBe(UNTITLED);
  });
});

describe('file tabs', () => {
  it('should name a file tab by its file and take its language from the extension', () => {
    expect(draftTitle({ id: 'a', code: '', title: 'Mine', file: '/work/app.tsx' })).toBe('app.tsx');
    expect(['/w/a.ts', '/w/a.tsx', '/w/a.js', '/w/a.jsx', '/w/a.mjs', 'C:\\w\\a.CJS'].map((file) => languageOf({ id: 'a', code: '', file }))).toEqual([
      'typescript',
      'typescript',
      'javascript',
      'javascript',
      'javascript',
      'javascript',
    ]);
    expect(languageOf({ id: 'a', code: '' })).toBe('typescript');
  });

  it('should offer .tsx for a draft with JSX and .ts otherwise, from its title', () => {
    expect(suggestedFileName({ id: 'a', code: 'const n = 1' })).toBe('untitled.ts');
    expect(suggestedFileName({ id: 'a', code: 'const view = <b>hi</b>', title: 'My: page/1' })).toBe('My- page-1.tsx');
  });

  it('should find the folder of a file on any OS', () => {
    expect([folderOf('/work/app.ts'), folderOf('/app.ts'), folderOf('C:\\work\\app.ts'), folderOf('C:\\app.ts')]).toEqual(['/work', '/', 'C:\\work', 'C:\\']);
  });
});
