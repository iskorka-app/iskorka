import { describe, expect, it } from 'vitest';

import { COMMANDS, chordOf, chordOfKeyPress, commandOfChord, displayChord, fixedShortcut, isChord, keybindingsFrom, needsModifier, parseChord, withChord } from '../src/shared/keybindings.ts';

const press = (code: string, modifiers: Partial<{ metaKey: boolean; ctrlKey: boolean; altKey: boolean; shiftKey: boolean }> = {}) => ({
  code,
  metaKey: false,
  ctrlKey: false,
  altKey: false,
  shiftKey: false,
  ...modifiers,
});

describe('keybindings', () => {
  it('should give every command a valid default and no two the same', () => {
    const chords = COMMANDS.map((command) => command.defaultChord).filter(Boolean);
    expect(chords.every((chord) => parseChord(chord) !== null)).toBe(true);
    expect(new Set(chords).size).toBe(chords.length);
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
    const changed = withChord({}, 'run', 'CmdOrCtrl+Enter');
    expect(changed).toEqual({ run: 'CmdOrCtrl+Enter' });
    expect(withChord(changed, 'run', 'CmdOrCtrl+R')).toEqual({});
    expect(chordOf('stop', withChord(changed, 'stop', ''))).toBe('');
    expect(commandOfChord('CmdOrCtrl+Enter', changed)?.id).toBe('run');
    expect(commandOfChord('CmdOrCtrl+R', changed)).toBeUndefined();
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
