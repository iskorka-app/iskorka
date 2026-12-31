import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { InvalidSettingsError, SettingsStore, parseSettings } from '../src/main/settings-store.ts';
import { DEFAULT_SETTINGS, LOOP_GUARD_TIME_MS_RANGE } from '../src/shared/settings.ts';
import type { Settings } from '../src/shared/settings.ts';

let root: string | undefined;

function newRoot(): string {
  root = mkdtempSync(path.join(os.tmpdir(), 'iskorka-settings-'));
  return root;
}

afterEach(() => {
  if (root) rmSync(root, { recursive: true, force: true });
  root = undefined;
});

const settingsFile = () => path.join(root as string, 'settings.json');
const brokenFiles = () => readdirSync(root as string).filter((name) => name.startsWith('settings.json.broken-'));

describe('SettingsStore', () => {
  it('should start with the defaults when nothing is stored', () => {
    expect(new SettingsStore(newRoot()).load()).toEqual(DEFAULT_SETTINGS);
  });

  it('should restore saved settings', () => {
    const saved: Settings = {
      theme: 'dracula',
      lightTheme: 'solarized-light',
      darkTheme: 'nord',
      outputMode: 'both',
      outputOrder: 'chronological',
      showUndefined: true,
      outputHighlight: false,
      dimStaleOutput: false,
      hatchStaleOutput: false,
      foldLongValues: true,
      codeFont: 'system',
      fontSize: 17,
      fontLigatures: false,
      lineNumbers: false,
      highlightActiveLine: false,
      bracketColours: false,
      wordWrap: false,
      loopGuardMode: 'iterations',
      loopGuardTimeMs: 2500,
      loopGuardIterations: 5000,
      outputShare: 0.55,
      newDraftEnvironment: 'browser',
      showWebView: false,
      webViewShare: 0.3,
      formatOnSave: true,
      formatPrintWidth: 100,
      formatTabWidth: 4,
      formatUseTabs: true,
      formatSemicolons: false,
      formatSingleQuote: true,
      formatTrailingCommas: 'es5',
      formatBracketSpacing: false,
      formatArrowParens: 'avoid',
      snippetsFolder: '/Users/someone/snippets',
      keybindings: { run: 'CmdOrCtrl+Enter', stop: '' },
      elixirPath: '/opt/homebrew/bin',
      checkForUpdates: false,
    };
    new SettingsStore(newRoot()).save(saved);
    expect(new SettingsStore(root as string).load()).toEqual(saved);
  });

  it('should fill settings an older file lacks with defaults and keep the file', () => {
    newRoot();
    writeFileSync(settingsFile(), JSON.stringify({ showUndefined: true }));
    expect(new SettingsStore(root as string).load()).toEqual({ ...DEFAULT_SETTINGS, showUndefined: true });
    expect(brokenFiles()).toEqual([]);
  });

  it('should read a file saved before the appearance settings, without losing a value', () => {
    newRoot();
    const m2File = {
      theme: 'nord',
      outputMode: 'both',
      outputOrder: 'chronological',
      showUndefined: true,
      loopGuardMode: 'iterations',
      loopGuardTimeMs: 2500,
      loopGuardIterations: 5000,
    };
    writeFileSync(settingsFile(), JSON.stringify(m2File));
    expect(new SettingsStore(root as string).load()).toEqual({ ...DEFAULT_SETTINGS, ...m2File });
    expect(brokenFiles()).toEqual([]);
  });

  it('should reject a font size outside its range and an unknown font', () => {
    expect(() => parseSettings({ fontSize: 9 })).toThrow(InvalidSettingsError);
    expect(() => parseSettings({ fontSize: 14.5 })).toThrow(InvalidSettingsError);
    expect(() => parseSettings({ codeFont: 'comic-sans' })).toThrow(InvalidSettingsError);
    expect(parseSettings({ fontSize: 24, codeFont: 'system' })).toEqual({ ...DEFAULT_SETTINGS, fontSize: 24, codeFont: 'system' });
  });

  it('should start with the defaults and keep a broken file aside', () => {
    newRoot();
    writeFileSync(settingsFile(), '{ not json');
    expect(new SettingsStore(root as string).load()).toEqual(DEFAULT_SETTINGS);
    expect(brokenFiles()).toHaveLength(1);
  });

  it('should treat a file with a bad value as broken', () => {
    newRoot();
    writeFileSync(settingsFile(), JSON.stringify({ outputMode: 'sideways' }));
    expect(new SettingsStore(root as string).load()).toEqual(DEFAULT_SETTINGS);
    expect(brokenFiles()).toHaveLength(1);
  });

  it('should write only the settings that differ from the defaults', () => {
    new SettingsStore(newRoot()).save({ ...DEFAULT_SETTINGS, outputMode: 'inline' });
    expect(JSON.parse(readFileSync(settingsFile(), 'utf8'))).toEqual({ version: 2, outputMode: 'inline' });
  });

  it('should not write empty keybindings, and keep the other settings when one shortcut is unknown', () => {
    const store = new SettingsStore(newRoot());
    store.save({ ...DEFAULT_SETTINGS, keybindings: {} });
    expect(JSON.parse(readFileSync(settingsFile(), 'utf8'))).toEqual({ version: 2 });
    writeFileSync(settingsFile(), JSON.stringify({ version: 2, fontSize: 18, keybindings: { run: 'CmdOrCtrl+Enter', 'removed-command': 'F2', stop: 'not a chord' } }));
    expect(store.load()).toEqual({ ...DEFAULT_SETTINGS, fontSize: 18, keybindings: { run: 'CmdOrCtrl+Enter' } });
    expect(brokenFiles()).toHaveLength(0);
  });

  it('should turn line numbers off in a file saved while they were on by default', () => {
    newRoot();
    // A real file of 2026-11-24: the user changed only the theme.
    const savedWithEveryKey = { ...DEFAULT_SETTINGS, theme: 'dracula', lineNumbers: true };
    writeFileSync(settingsFile(), JSON.stringify(savedWithEveryKey));
    const store = new SettingsStore(root as string);
    expect(store.load()).toEqual({ ...DEFAULT_SETTINGS, theme: 'dracula' });

    store.save(store.load());
    expect(JSON.parse(readFileSync(settingsFile(), 'utf8'))).toEqual({ version: 2, theme: 'dracula' });
  });

  it('should keep line numbers the user turned on', () => {
    new SettingsStore(newRoot()).save({ ...DEFAULT_SETTINGS, lineNumbers: true });
    expect(new SettingsStore(root as string).load()).toEqual({ ...DEFAULT_SETTINGS, lineNumbers: true });
  });
});

describe('parseSettings', () => {
  it('should reject a limit outside its range', () => {
    expect(() => parseSettings({ loopGuardTimeMs: LOOP_GUARD_TIME_MS_RANGE.max + 1 })).toThrow(InvalidSettingsError);
    expect(() => parseSettings({ loopGuardTimeMs: 1500.5 })).toThrow(InvalidSettingsError);
  });

  it('should reject a value that is not an object', () => {
    expect(() => parseSettings([])).toThrow(InvalidSettingsError);
    expect(() => parseSettings(null)).toThrow(InvalidSettingsError);
  });

  it('should accept a known theme or system, and reject an unknown one', () => {
    expect(parseSettings({ theme: 'system', darkTheme: 'dracula' })).toMatchObject({ theme: 'system', darkTheme: 'dracula' });
    expect(() => parseSettings({ theme: 'neon-nights' })).toThrow(InvalidSettingsError);
  });

  it('should drop unknown keys', () => {
    expect(parseSettings({ colour: 'dark', showUndefined: true })).toEqual({ ...DEFAULT_SETTINGS, showUndefined: true });
  });
});
