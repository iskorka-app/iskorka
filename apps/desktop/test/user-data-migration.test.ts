import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { migrateUserData } from '../src/main/user-data-migration.ts';

let appData: string | undefined;

function newAppData(): string {
  appData = mkdtempSync(path.join(os.tmpdir(), 'iskorka-migration-'));
  return appData;
}

afterEach(() => {
  if (appData) rmSync(appData, { recursive: true, force: true });
  appData = undefined;
});

function write(file: string, text: string): void {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, text);
}

/** A profile as the app leaves it, with Chromium's own files and the caches next to the app's. */
function oldProfile(folder: string, marker: string): void {
  write(path.join(folder, 'settings.json'), `{"theme":"${marker}"}`);
  write(path.join(folder, 'drafts.json'), `{"open":[{"id":"${marker}","code":"1"}]}`);
  write(path.join(folder, 'drafts', marker, 'data.json'), '{}');
  write(path.join(folder, 'environment.json'), '{"encrypted":"AAAA"}');
  write(path.join(folder, 'recent-files.json'), '[]');
  write(path.join(folder, 'snippets', 'fetch.md'), '# fetch');
  write(path.join(folder, 'package-store', 'node_modules', 'ms', 'package.json'), '{"name":"ms"}');
  write(path.join(folder, 'download-cache', 'index-v5', 'entry'), 'x');
  write(path.join(folder, 'beam-runner', '_build', 'runner.beam'), 'x');
  write(path.join(folder, 'browser-deps', 'bundle.js'), 'x');
  write(path.join(folder, 'Local State'), '{}');
}

function touch(folder: string, date: Date): void {
  for (const file of ['settings.json', 'drafts.json']) utimesSync(path.join(folder, file), date, date);
}

describe('migrateUserData', () => {
  it("should move the app's own files from the old profile and leave Chromium's files and the caches", () => {
    const root = newAppData();
    const old = path.join(root, '@coderunners', 'desktop');
    const target = path.join(root, 'Iskorka');
    oldProfile(old, 'dev');

    expect(migrateUserData(target, [old])).toBe(old);

    const moved = ['settings.json', 'drafts.json', 'drafts/dev/data.json', 'environment.json', 'recent-files.json', 'snippets/fetch.md', 'package-store/node_modules/ms/package.json', 'download-cache/index-v5/entry'];
    for (const entry of moved) {
      expect(existsSync(path.join(target, entry)), entry).toBe(true);
      expect(existsSync(path.join(old, entry)), entry).toBe(false);
    }
    expect(readFileSync(path.join(target, 'settings.json'), 'utf8')).toBe('{"theme":"dev"}');
    for (const left of ['beam-runner', 'browser-deps', 'Local State']) {
      expect(existsSync(path.join(old, left)), left).toBe(true);
      expect(existsSync(path.join(target, left)), left).toBe(false);
    }
  });

  it("should leave everything as it is once the new profile has the app's files", () => {
    const root = newAppData();
    const old = path.join(root, 'coderunners');
    const target = path.join(root, 'Iskorka');
    oldProfile(old, 'old');
    write(path.join(target, 'settings.json'), '{"theme":"new"}');

    expect(migrateUserData(target, [old])).toBeUndefined();

    expect(readFileSync(path.join(target, 'settings.json'), 'utf8')).toBe('{"theme":"new"}');
    expect(existsSync(path.join(target, 'drafts.json'))).toBe(false);
    expect(existsSync(path.join(old, 'drafts.json'))).toBe(true);
  });

  it('should move into a new profile that Chromium has already started', () => {
    const root = newAppData();
    const old = path.join(root, 'coderunners');
    const target = path.join(root, 'Iskorka');
    oldProfile(old, 'old');
    write(path.join(target, 'Local State'), '{}');

    expect(migrateUserData(target, [old])).toBe(old);
    expect(readFileSync(path.join(target, 'drafts.json'), 'utf8')).toContain('"old"');
  });

  it('should take the most recently used of two old profiles', () => {
    const root = newAppData();
    const dev = path.join(root, '@coderunners', 'desktop');
    const packaged = path.join(root, 'coderunners');
    const target = path.join(root, 'Iskorka');
    oldProfile(dev, 'dev');
    oldProfile(packaged, 'packaged');
    touch(dev, new Date('2026-11-26T10:00:00Z'));
    touch(packaged, new Date('2026-11-27T10:00:00Z'));

    expect(migrateUserData(target, [dev, packaged])).toBe(packaged);
    expect(readFileSync(path.join(target, 'settings.json'), 'utf8')).toBe('{"theme":"packaged"}');
    expect(existsSync(path.join(dev, 'settings.json'))).toBe(true);
  });

  it('should do nothing without an old profile', () => {
    const root = newAppData();
    const target = path.join(root, 'Iskorka');

    expect(migrateUserData(target, [path.join(root, 'coderunners')])).toBeUndefined();
    expect(existsSync(target)).toBe(false);
  });
});
