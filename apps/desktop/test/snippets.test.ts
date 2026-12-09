import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { SnippetStore } from '../src/main/snippet-store.ts';
import { parseSnippet, parseSnippets, snippetFits, snippetSlug, snippetText, snippetsText } from '../src/shared/snippets.ts';
import type { SnippetFields } from '../src/shared/snippets.ts';

let root: string | undefined;

function newFolder(): string {
  root = mkdtempSync(path.join(os.tmpdir(), 'iskorka-snippets-'));
  return path.join(root, 'snippets');
}

afterEach(() => {
  if (root) rmSync(root, { recursive: true, force: true });
  root = undefined;
});

const fetchJson: SnippetFields = { name: 'Fetch JSON', description: 'Fetches a URL and parses the JSON body', language: 'ts', body: 'const response = await fetch(url)\nawait response.json()' };

describe('snippet files', () => {
  it('should write front matter and a code block that read back the same', () => {
    const text = snippetText(fetchJson);
    expect(text).toBe('---\nname: Fetch JSON\ndescription: Fetches a URL and parses the JSON body\n---\n\n```ts\nconst response = await fetch(url)\nawait response.json()\n```\n');
    expect(parseSnippet(text)).toEqual(fetchJson);
  });

  it('should keep a body with backticks, dollar signs and edge newlines byte for byte', () => {
    const body = '\nconst md = `\n```js\nx\n```\n`\nconst price = `${1}$`\n';
    const tricky: SnippetFields = { name: '"Quoted" name: with colon', description: ' padded ', language: 'js', body };
    const text = snippetText(tricky);
    expect(text).toContain('````js\n');
    expect(parseSnippet(text)).toEqual(tricky);
  });

  it('should read a hand-written file with notes, CRLF and a language alias', () => {
    const text = '---\r\nname: Sum\r\n---\r\nAdds two numbers.\r\n\r\n~~~javascript\r\nconst sum = (a, b) => a + b\r\n~~~\r\nMore notes.\r\n';
    expect(parseSnippet(text)).toEqual({ name: 'Sum', description: '', language: 'js', body: 'const sum = (a, b) => a + b' });
  });

  it('should not read a file without a name or without a code block', () => {
    expect(parseSnippet('---\ndescription: nameless\n---\n```ts\n1\n```\n')).toBeNull();
    expect(parseSnippet('---\nname: Empty\n---\nJust notes.\n')).toBeNull();
    expect(parseSnippet('```ts\n1\n```\n')).toBeNull();
  });

  it('should read every snippet of an export, a body with a front matter fence among them', () => {
    const fenced: SnippetFields = { name: 'Front matter', description: '', language: 'js', body: '---\nname: not a snippet\n---' };
    const sum: SnippetFields = { name: 'Sum', description: 'Adds', language: 'ts', body: 'a + b' };
    expect(parseSnippets(snippetsText([fetchJson, fenced, sum]))).toEqual([fetchJson, fenced, sum]);
    expect(parseSnippets('---\nname: No block\n---\n\n' + snippetText(sum))).toEqual([sum]);
  });

  it('should make file names from any name', () => {
    expect(snippetSlug('Fetch JSON')).toBe('fetch-json');
    expect(snippetSlug('  Запрос к API / v2  ')).toBe('запрос-к-api-v2');
    expect(snippetSlug('***')).toBe('snippet');
  });

  it('should offer TypeScript bodies only in TypeScript tabs', () => {
    expect(snippetFits('ts', 'typescript')).toBe(true);
    expect(snippetFits('tsx', 'javascript')).toBe(false);
    expect(snippetFits('js', 'typescript')).toBe(true);
    expect(snippetFits('ex', 'typescript')).toBe(false);
  });
});

describe('SnippetStore', () => {
  it('should list nothing before the folder exists', async () => {
    expect(await new SnippetStore(newFolder()).list()).toEqual([]);
  });

  it('should create a file per snippet and refuse a name that is taken in any case', async () => {
    const folder = newFolder();
    const store = new SnippetStore(folder);
    const created = await store.create(fetchJson);
    expect(created).toEqual({ ok: true, snippets: [{ id: 'fetch-json.md', ...fetchJson }] });
    expect(readFileSync(path.join(folder, 'fetch-json.md'), 'utf8')).toBe(snippetText(fetchJson));
    expect(await store.create({ ...fetchJson, name: 'fetch json' })).toEqual({ ok: false, error: 'There is a snippet named “fetch json” already' });
  });

  it('should never write over a file of the same slug', async () => {
    const folder = newFolder();
    mkdirSync(folder);
    writeFileSync(path.join(folder, 'fetch-json.md'), 'notes of the user, not a snippet');
    const store = new SnippetStore(folder);
    const result = await store.create(fetchJson);
    expect(result).toMatchObject({ ok: true, snippets: [{ id: 'fetch-json-2.md' }] });
    expect(readFileSync(path.join(folder, 'fetch-json.md'), 'utf8')).toBe('notes of the user, not a snippet');
    expect(readdirSync(folder).sort()).toEqual(['fetch-json-2.md', 'fetch-json.md']);
  });

  it('should move the file with a rename and keep it for a new description', async () => {
    const folder = newFolder();
    const store = new SnippetStore(folder);
    await store.create(fetchJson);
    await store.create({ ...fetchJson, name: 'Other' });
    expect(await store.update('fetch-json.md', 'Other', '')).toMatchObject({ ok: false });
    expect(await store.update('fetch-json.md', 'Fetch Json', 'New words')).toMatchObject({ ok: true });
    expect(existsSync(path.join(folder, 'fetch-json.md'))).toBe(true);
    const renamed = await store.update('fetch-json.md', 'Load JSON', 'New words');
    expect(renamed).toMatchObject({ ok: true, snippets: [{ id: 'load-json.md', name: 'Load JSON', description: 'New words', body: fetchJson.body }, { name: 'Other' }] });
    expect(existsSync(path.join(folder, 'fetch-json.md'))).toBe(false);
  });

  it('should tell listeners about each change and leave out files that are not snippets', async () => {
    const folder = newFolder();
    mkdirSync(folder);
    writeFileSync(path.join(folder, 'README.md'), '# My snippets\n');
    const store = new SnippetStore(folder);
    const seen: string[][] = [];
    store.onChange((snippets) => seen.push(snippets.map((snippet) => snippet.id)));
    await store.create(fetchJson);
    await store.remove('fetch-json.md');
    expect(seen).toEqual([['fetch-json.md'], []]);
    expect(readdirSync(folder)).toEqual(['README.md']);
  });

  it('should import new snippets and settle taken names as asked', async () => {
    const store = new SnippetStore(newFolder());
    const sum: SnippetFields = { name: 'Sum', description: 'Adds', language: 'ts', body: 'a + b' };
    await store.create(fetchJson);
    await store.create(sum);
    const otherSum = { ...sum, body: 'b + a' };
    const fresh: SnippetFields = { name: 'Fresh', description: '', language: 'js', body: '1' };

    expect(await store.import([fetchJson, otherSum, fresh], 'skip')).toEqual({ ok: true, imported: 1, replaced: 0, skipped: 2 });
    expect(await store.import([{ ...otherSum, name: 'SUM' }], 'replace')).toEqual({ ok: true, imported: 0, replaced: 1, skipped: 0 });
    expect((await store.list()).find((snippet) => snippet.name === 'Sum')?.body).toBe('b + a');
    expect(await store.import([sum, sum], 'keep-both')).toEqual({ ok: true, imported: 2, replaced: 0, skipped: 0 });
    expect((await store.list()).map((snippet) => snippet.name)).toEqual(['Fetch JSON', 'Fresh', 'Sum', 'Sum (2)', 'Sum (3)']);
  });

  it('should bring the snippets of another folder and tell listeners', async () => {
    const folder = newFolder();
    const other = path.join(path.dirname(folder), 'synced');
    mkdirSync(other);
    writeFileSync(path.join(other, 'sum.md'), snippetText({ name: 'Sum', description: '', language: 'ts', body: 'a + b' }));
    const store = new SnippetStore(folder);
    await store.create(fetchJson);
    const seen: string[][] = [];
    store.onChange((snippets) => seen.push(snippets.map((snippet) => snippet.name)));
    await store.setFolder(other);
    await store.setFolder(other);
    expect(seen).toEqual([['Sum']]);
    expect(existsSync(path.join(folder, 'fetch-json.md'))).toBe(true);
  });
});
