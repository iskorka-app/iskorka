import type { MenuCommand } from '../../../shared/ipc.ts';
import { COMMANDS, chordsOf, parseChord } from '../../../shared/keybindings.ts';
import type { Keybindings } from '../../../shared/keybindings.ts';
import { monaco } from './monaco.ts';

// The commands' shortcuts inside the editor. The menu runs them
// everywhere else (main/menu.ts); a key reaches the editor first, so a chord
// the editor has a meaning for (⌘↩ inserts a line) runs the command here
// instead, and the menu does not see it.

const { KeyCode, KeyMod } = monaco;

const NAMED_KEYS: Readonly<Record<string, monaco.KeyCode>> = {
  Enter: KeyCode.Enter,
  Esc: KeyCode.Escape,
  Tab: KeyCode.Tab,
  Space: KeyCode.Space,
  Backspace: KeyCode.Backspace,
  Delete: KeyCode.Delete,
  Up: KeyCode.UpArrow,
  Down: KeyCode.DownArrow,
  Left: KeyCode.LeftArrow,
  Right: KeyCode.RightArrow,
  Home: KeyCode.Home,
  End: KeyCode.End,
  PageUp: KeyCode.PageUp,
  PageDown: KeyCode.PageDown,
  ',': KeyCode.Comma,
  '.': KeyCode.Period,
  '/': KeyCode.Slash,
  ';': KeyCode.Semicolon,
  "'": KeyCode.Quote,
  '[': KeyCode.BracketLeft,
  ']': KeyCode.BracketRight,
  '\\': KeyCode.Backslash,
  '-': KeyCode.Minus,
  '=': KeyCode.Equal,
  '`': KeyCode.Backquote,
};

function keyCodeOf(key: string): monaco.KeyCode | undefined {
  if (/^[A-Z]$/.test(key)) return KeyCode[`Key${key}` as keyof typeof KeyCode];
  if (/^\d$/.test(key)) return KeyCode[`Digit${key}` as keyof typeof KeyCode];
  if (/^F\d{1,2}$/.test(key)) return KeyCode[key as keyof typeof KeyCode];
  return NAMED_KEYS[key];
}

/** Monaco's number for a chord; null for no shortcut. */
export function editorKeybindingOf(chord: string): number | null {
  const parsed = parseChord(chord);
  const keyCode = parsed ? keyCodeOf(parsed.key) : undefined;
  if (!parsed || keyCode === undefined) return null;
  return (parsed.cmdOrCtrl ? KeyMod.CtrlCmd : 0) | (parsed.ctrl ? KeyMod.WinCtrl : 0) | (parsed.alt ? KeyMod.Alt : 0) | (parsed.shift ? KeyMod.Shift : 0) | keyCode;
}

/** Monaco formats on these keys by itself; Format Document's own chord replaces them. */
const EDITOR_FORMAT_KEYS = [KeyMod.Shift | KeyMod.Alt | KeyCode.KeyF, KeyMod.CtrlCmd | KeyMod.Shift | KeyCode.KeyI];

let runCommand: (command: MenuCommand) => void = () => undefined;
let commandsRegistered = false;

/** Puts the current chords into the editor; `run` gets the command of a chord pressed there. Dispose before the next call. */
export function applyEditorKeybindings(keybindings: Keybindings, run: (command: MenuCommand) => void): monaco.IDisposable {
  runCommand = run;
  if (!commandsRegistered) {
    for (const { id } of COMMANDS) monaco.editor.registerCommand(`iskorka.${id}`, () => runCommand(id));
    commandsRegistered = true;
  }
  const rules: monaco.editor.IKeybindingRule[] = EDITOR_FORMAT_KEYS.map((keybinding) => ({ keybinding, command: '-editor.action.formatDocument' }));
  for (const { id } of COMMANDS) {
    for (const chord of chordsOf(id, keybindings, window.iskorka.platform)) {
      const keybinding = editorKeybindingOf(chord);
      if (keybinding !== null) rules.push({ keybinding, command: `iskorka.${id}`, when: 'editorTextFocus' });
    }
  }
  return monaco.editor.addKeybindingRules(rules);
}
