// Keyboard shortcuts of the app's commands: one registry that
// the menu, the editor and the settings read. A chord is written as an
// Electron accelerator with its modifiers in a fixed order: CmdOrCtrl, Ctrl
// (only on macOS, where it is the Control key beside Command), Alt, Shift,
// then the key. An empty chord means no shortcut.

import type { MenuCommand } from './ipc.ts';

export interface CommandInfo {
  id: MenuCommand;
  label: string;
  defaultChord: string;
}

export const COMMANDS: readonly CommandInfo[] = [
  { id: 'run', label: 'Run', defaultChord: 'CmdOrCtrl+R' },
  { id: 'stop', label: 'Stop', defaultChord: 'CmdOrCtrl+Shift+R' },
  { id: 'new-draft', label: 'New Draft', defaultChord: 'CmdOrCtrl+T' },
  { id: 'reopen-draft', label: 'Reopen Closed Draft', defaultChord: 'CmdOrCtrl+Shift+T' },
  { id: 'close-draft', label: 'Close Draft', defaultChord: 'CmdOrCtrl+W' },
  { id: 'open-file', label: 'Open…', defaultChord: 'CmdOrCtrl+O' },
  { id: 'save', label: 'Save', defaultChord: 'CmdOrCtrl+S' },
  { id: 'save-as', label: 'Save As…', defaultChord: 'CmdOrCtrl+Shift+S' },
  { id: 'format-document', label: 'Format Document', defaultChord: 'Alt+Shift+F' },
  { id: 'toggle-logpoint', label: 'Toggle Logpoint', defaultChord: 'F9' },
  { id: 'clear-logpoints', label: 'Remove All Logpoints', defaultChord: 'CmdOrCtrl+Shift+F9' },
  { id: 'toggle-word-wrap', label: 'Word Wrap', defaultChord: 'Alt+Z' },
  { id: 'choose-working-folder', label: 'Choose Working Folder…', defaultChord: '' },
  { id: 'reset-working-folder', label: 'Use the Default Working Folder', defaultChord: '' },
  { id: 'open-settings', label: 'Settings', defaultChord: 'CmdOrCtrl+,' },
];

/** The user's chords where they differ from the defaults; '' takes a command's shortcut away. */
export type Keybindings = Readonly<Partial<Record<MenuCommand, string>>>;

const COMMAND_IDS = new Set<string>(COMMANDS.map((command) => command.id));

const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('');
const DIGITS = '0123456789'.split('');
const FUNCTION_KEYS = Array.from({ length: 24 }, (_, index) => `F${index + 1}`);
/** Keyboard event codes of the other keys, by their name in a chord. */
const NAMED_KEY_CODES: Readonly<Record<string, string>> = {
  Enter: 'Enter',
  Esc: 'Escape',
  Tab: 'Tab',
  Space: 'Space',
  Backspace: 'Backspace',
  Delete: 'Delete',
  Up: 'ArrowUp',
  Down: 'ArrowDown',
  Left: 'ArrowLeft',
  Right: 'ArrowRight',
  Home: 'Home',
  End: 'End',
  PageUp: 'PageUp',
  PageDown: 'PageDown',
  ',': 'Comma',
  '.': 'Period',
  '/': 'Slash',
  ';': 'Semicolon',
  "'": 'Quote',
  '[': 'BracketLeft',
  ']': 'BracketRight',
  '\\': 'Backslash',
  '-': 'Minus',
  '=': 'Equal',
  '`': 'Backquote',
};

/** Every key a chord can end with. */
export const CHORD_KEYS: readonly string[] = [...LETTERS, ...DIGITS, ...FUNCTION_KEYS, ...Object.keys(NAMED_KEY_CODES)];
const CHORD_KEY_SET = new Set(CHORD_KEYS);

/** The physical key of a keyboard event, so a chord means the same key in any layout (Cyrillic included). */
function keyOfCode(code: string): string | null {
  if (/^Key[A-Z]$/.test(code)) return code.slice(3);
  if (/^Digit\d$/.test(code)) return code.slice(5);
  if (/^F\d{1,2}$/.test(code) && CHORD_KEY_SET.has(code)) return code;
  if (code === 'NumpadEnter') return 'Enter';
  return Object.entries(NAMED_KEY_CODES).find(([, eventCode]) => eventCode === code)?.[0] ?? null;
}

export interface Chord {
  /** Command on macOS, Ctrl elsewhere. */
  cmdOrCtrl: boolean;
  /** The Control key on macOS; never set elsewhere, where Ctrl is cmdOrCtrl. */
  ctrl: boolean;
  alt: boolean;
  shift: boolean;
  key: string;
}

export function parseChord(chord: string): Chord | null {
  const parts = chord.split('+');
  // `CmdOrCtrl++` would be the plus key; it is not a chord key here.
  const key = parts.pop();
  if (key === undefined || !CHORD_KEY_SET.has(key)) return null;
  const modifiers = new Set(parts);
  const parsed: Chord = { cmdOrCtrl: modifiers.has('CmdOrCtrl'), ctrl: modifiers.has('Ctrl'), alt: modifiers.has('Alt'), shift: modifiers.has('Shift'), key };
  return chordText(parsed) === chord ? parsed : null;
}

export function chordText({ cmdOrCtrl, ctrl, alt, shift, key }: Chord): string {
  return [cmdOrCtrl && 'CmdOrCtrl', ctrl && 'Ctrl', alt && 'Alt', shift && 'Shift', key].filter(Boolean).join('+');
}

export const isChord = (value: unknown): value is string => typeof value === 'string' && (value === '' || parseChord(value) !== null);

export interface KeyPress {
  code: string;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
}

/** The chord of a key press; null while only modifiers are down, or for a key no chord uses (the Windows key among them). */
export function chordOfKeyPress(press: KeyPress, platform: string): string | null {
  const key = keyOfCode(press.code);
  const mac = platform === 'darwin';
  if (!key || (!mac && press.metaKey)) return null;
  return chordText({ cmdOrCtrl: mac ? press.metaKey : press.ctrlKey, ctrl: mac && press.ctrlKey, alt: press.altKey, shift: press.shiftKey, key });
}

/** A chord's shortcut in the menu's own spelling. */
export const acceleratorOf = (chord: string): string | undefined => (chord ? chord : undefined);

const MAC_KEY_SYMBOLS: Readonly<Record<string, string>> = {
  Enter: '↩',
  Esc: '⎋',
  Tab: '⇥',
  Backspace: '⌫',
  Delete: '⌦',
  Up: '↑',
  Down: '↓',
  Left: '←',
  Right: '→',
  PageUp: '⇞',
  PageDown: '⇟',
};

/** As the menu shows it: ⌃⌥⇧⌘R on macOS, Ctrl+Alt+Shift+R elsewhere; '' for no shortcut. */
export function displayChord(chord: string, platform: string): string {
  const parsed = parseChord(chord);
  if (!parsed) return '';
  if (platform === 'darwin') {
    return `${parsed.ctrl ? '⌃' : ''}${parsed.alt ? '⌥' : ''}${parsed.shift ? '⇧' : ''}${parsed.cmdOrCtrl ? '⌘' : ''}${MAC_KEY_SYMBOLS[parsed.key] ?? parsed.key}`;
  }
  return [parsed.cmdOrCtrl && 'Ctrl', parsed.alt && 'Alt', parsed.shift && 'Shift', parsed.key].filter(Boolean).join('+');
}

export function chordOf(command: MenuCommand, keybindings: Keybindings): string {
  return keybindings[command] ?? COMMANDS.find((info) => info.id === command)?.defaultChord ?? '';
}

/** The command a chord runs now, if any. */
export function commandOfChord(chord: string, keybindings: Keybindings): CommandInfo | undefined {
  return chord ? COMMANDS.find((info) => chordOf(info.id, keybindings) === chord) : undefined;
}

/** Keeps the chords of known commands; anything else (a command of another version, a broken chord) is dropped, not fatal. */
export function keybindingsFrom(value: unknown): Keybindings {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return {};
  return Object.fromEntries(Object.entries(value).filter(([command, chord]) => COMMAND_IDS.has(command) && isChord(chord))) as Keybindings;
}

/** `command` gets `chord`; a chord equal to the default is not kept. */
export function withChord(keybindings: Keybindings, command: MenuCommand, chord: string): Keybindings {
  const { [command]: _replaced, ...rest } = keybindings;
  return chord === chordOf(command, {}) ? rest : { ...rest, [command]: chord };
}

/** Shortcuts the app or the system keeps (the Edit and Window menus, quitting); no command can take them. */
export function fixedShortcut(chord: string, platform: string): string | null {
  const mac = platform === 'darwin';
  const fixed: Record<string, string> = {
    'CmdOrCtrl+Z': 'Undo',
    'CmdOrCtrl+X': 'Cut',
    'CmdOrCtrl+C': 'Copy',
    'CmdOrCtrl+V': 'Paste',
    'CmdOrCtrl+A': 'Select All',
    ...(mac
      ? {
          'CmdOrCtrl+Shift+Z': 'Redo',
          'CmdOrCtrl+Alt+Shift+V': 'Paste and Match Style',
          'CmdOrCtrl+Q': 'Quit',
          'CmdOrCtrl+H': 'Hide',
          'CmdOrCtrl+Alt+H': 'Hide Others',
          'CmdOrCtrl+M': 'Minimize',
          'CmdOrCtrl+Shift+W': 'Close Window',
          'CmdOrCtrl+Ctrl+F': 'Full Screen',
        }
      : { 'CmdOrCtrl+Y': 'Redo', F11: 'Full Screen', 'Alt+F4': 'Close Window' }),
  };
  return fixed[chord] ?? null;
}

/** A chord without Command, Ctrl or Alt would type into the editor; function keys are the exception. */
export function needsModifier(chord: string): boolean {
  const parsed = parseChord(chord);
  return parsed !== null && !parsed.cmdOrCtrl && !parsed.ctrl && !parsed.alt && !/^F\d+$/.test(parsed.key);
}
