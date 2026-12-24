import { describe, expect, it } from 'vitest';

import {
  COMMANDS,
  chordOf,
  chordOfKeyPress,
  chordsOf,
  commandOfChord,
  displayChord,
  fixedShortcut,
  isChord,
  keybindingsFrom,
  needsModifier,
  parseChord,
  withChord,
  withChordTaken,
} from '../src/shared/keybindings.ts';

const press = (code: string, modifiers: Partial<{ metaKey: boolean; ctrlKey: boolean; altKey: boolean; shiftKey: boolean }> = {}) => ({
  code,
  metaKey: false,
  ctrlKey: false,
  altKey: false,
  shiftKey: false,
  ...modifiers,
});

describe('keybindings', () => {
  it.each(['darwin', 'win32', 'linux'])('should give the commands valid defaults on %s, none the same, fixed or typing', (platform) => {
    const chords = COMMANDS.flatMap((command) => chordsOf(command.id, {}, platform));
    expect(chords.every((chord) => parseChord(chord) !== null)).toBe(true);
    expect(new Set(chords).size).toBe(chords.length);
    expect(chords.filter((chord) => fixedShortcut(chord, platform) !== null || needsModifier(chord))).toEqual([]);
    // Ctrl beside Command is a macOS chord; elsewhere no key press has it.
    if (platform !== 'darwin') expect(chords.filter((chord) => parseChord(chord)?.ctrl)).toEqual([]);
  });

  it('should switch drafts with Control and Tab on every platform, and with the platform\'s second chord', () => {
    expect(chordsOf('next-draft', {}, 'darwin')).toEqual(['Ctrl+Tab', 'CmdOrCtrl+Shift+]']);
    expect(chordsOf('previous-draft', {}, 'win32')).toEqual(['CmdOrCtrl+Shift+Tab', 'CmdOrCtrl+PageUp']);
    for (const platform of ['darwin', 'win32', 'linux']) {
      expect(commandOfChord(chordOfKeyPress(press('Tab', { ctrlKey: true }), platform) ?? '', {}, platform)?.id).toBe('next-draft');
    }
  });

  it('should drop the second chord with the first one the user changes', () => {
    expect(chordsOf('next-draft', { 'next-draft': 'F6' }, 'linux')).toEqual(['F6']);
    expect(chordsOf('next-draft', { 'next-draft': '' }, 'linux')).toEqual([]);
  });

  it('should leave a chord to the command the user gave it to before it became a default', () => {
    const keybindings = { run: 'CmdOrCtrl+1', stop: 'CmdOrCtrl+PageDown' };
    expect(chordsOf('go-to-draft-1', keybindings, 'linux')).toEqual([]);
    expect(chordsOf('next-draft', keybindings, 'linux')).toEqual(['CmdOrCtrl+Tab']);
    expect(commandOfChord('CmdOrCtrl+1', keybindings, 'linux')?.id).toBe('run');
  });

  it('should take a chord from its command, which keeps its other one', () => {
    expect(withChordTaken({}, 'stop', 'CmdOrCtrl+R', 'linux')).toEqual({ run: '', stop: 'CmdOrCtrl+R' });
    const taken = withChordTaken({}, 'run', 'CmdOrCtrl+PageDown', 'linux');
    expect(taken).toEqual({ run: 'CmdOrCtrl+PageDown' });
    expect(chordsOf('next-draft', taken, 'linux')).toEqual(['CmdOrCtrl+Tab']);
  });

  it('should read the chord of a key press by its physical key, on each platform', () => {
    // A Cyrillic layout still reports KeyR for the R key.
    expect(chordOfKeyPress(press('KeyR', { metaKey: true, shiftKey: true }), 'darwin')).toBe('CmdOrCtrl+Shift+R');
    expect(chordOfKeyPress(press('KeyR', { ctrlKey: true, shiftKey: true }), 'win32')).toBe('CmdOrCtrl+Shift+R');
    expect(chordOfKeyPress(press('Enter', { ctrlKey: true, metaKey: true }), 'darwin')).toBe('CmdOrCtrl+Ctrl+Enter');
    expect(chordOfKeyPress(press('BracketLeft', { altKey: true }), 'linux')).toBe('Alt+[');
    expect(chordOfKeyPress(press('Backquote', { ctrlKey: true }), 'linux')).toBe('CmdOrCtrl+`');
    expect(chordOfKeyPress(press('F12'), 'linux')).toBe('F12');
    expect(chordOfKeyPress(press('ShiftLeft', { shiftKey: true }), 'darwin')).toBeNull();
    expect(chordOfKeyPress(press('KeyK', { metaKey: true }), 'win32')).toBeNull();
  });

  it('should show chords as each platform writes them', () => {
    expect(displayChord('CmdOrCtrl+Shift+R', 'darwin')).toBe('⇧⌘R');
    expect(displayChord('CmdOrCtrl+Ctrl+Alt+Enter', 'darwin')).toBe('⌃⌥⌘↩');
    expect(displayChord('CmdOrCtrl+Shift+R', 'linux')).toBe('Ctrl+Shift+R');
    expect(displayChord('Alt+Shift+F', 'win32')).toBe('Alt+Shift+F');
    expect(displayChord('', 'darwin')).toBe('');
  });

  it('should accept only canonical chords', () => {
    expect(isChord('')).toBe(true);
    expect(isChord('CmdOrCtrl+,')).toBe(true);
    expect(isChord('Shift+CmdOrCtrl+R')).toBe(false);
    expect(isChord('CmdOrCtrl+Plus')).toBe(false);
    expect(isChord('CmdOrCtrl')).toBe(false);
  });

  it('should keep only known commands and valid chords from a stored value', () => {
    expect(keybindingsFrom({ run: 'CmdOrCtrl+Enter', stop: '', 'gone-command': 'F2', save: 'Cmd+S' })).toEqual({ run: 'CmdOrCtrl+Enter', stop: '' });
    expect(keybindingsFrom('run')).toEqual({});
  });

  it('should keep only chords that differ from the defaults, and find who has a chord', () => {
    const changed = withChord({}, 'run', 'CmdOrCtrl+Enter', 'linux');
    expect(changed).toEqual({ run: 'CmdOrCtrl+Enter' });
    expect(withChord(changed, 'run', 'CmdOrCtrl+R', 'linux')).toEqual({});
    expect(chordOf('stop', withChord(changed, 'stop', '', 'linux'), 'linux')).toBe('');
    expect(commandOfChord('CmdOrCtrl+Enter', changed, 'linux')?.id).toBe('run');
    expect(commandOfChord('CmdOrCtrl+R', changed, 'linux')).toBeUndefined();
  });

  it('should refuse fixed shortcuts and keys that would type', () => {
    expect(fixedShortcut('CmdOrCtrl+C', 'linux')).toBe('Copy');
    expect(fixedShortcut('CmdOrCtrl+Q', 'darwin')).toBe('Quit');
    expect(fixedShortcut('CmdOrCtrl+Q', 'linux')).toBeNull();
    expect(needsModifier('Shift+K')).toBe(true);
    expect(needsModifier('F5')).toBe(false);
    expect(needsModifier('Alt+K')).toBe(false);
  });
});
