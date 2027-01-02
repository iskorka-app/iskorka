import { BrowserWindow, Menu, app } from 'electron';
import type { MenuItemConstructorOptions } from 'electron';

import { MENU_COMMAND_CHANNEL } from '../shared/ipc.ts';
import type { MenuCommand } from '../shared/ipc.ts';
import { COMMANDS, GO_TO_DRAFT_COMMANDS, acceleratorOf, chordOf, secondChordOf } from '../shared/keybindings.ts';
import type { Keybindings } from '../shared/keybindings.ts';
import type { OutputOrder } from '../shared/settings.ts';

// The single app window gets the command even when it is not focused.
const sendCommand = (id: MenuCommand) => (): void =>
  (BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0])?.webContents.send(MENU_COMMAND_CHANNEL, id);

/** A command's shortcut, from the user's keybindings; none at all while one is being recorded. */
type ShortcutOf = (id: MenuCommand) => string | undefined;

/** A command of the registry (shared/keybindings.ts) as a menu item; `label` only where a platform names it otherwise. */
function command(id: MenuCommand, shortcutOf: ShortcutOf, label = COMMANDS.find((info) => info.id === id)?.label ?? id): MenuItemConstructorOptions {
  const accelerator = shortcutOf(id);
  return { id, label, ...(accelerator ? { accelerator } : {}), click: sendCommand(id) };
}

/** A menu item has one accelerator, so a command's second chord sits on a hidden twin of its item. */
function secondChordItems(ids: readonly MenuCommand[], secondShortcutOf: ShortcutOf): MenuItemConstructorOptions[] {
  return ids.flatMap((id) => {
    const accelerator = secondShortcutOf(id);
    return accelerator ? [{ id: `${id}-second-chord`, label: id, accelerator, visible: false, click: sendCommand(id) }] : [];
  });
}

// Electron's appMenu role has no Settings item, so the macOS app menu is spelled out.
function macAppMenu(about: MenuItemConstructorOptions, checkForUpdates: MenuItemConstructorOptions, settings: MenuItemConstructorOptions): MenuItemConstructorOptions {
  return {
    label: app.name,
    submenu: [
      about,
      checkForUpdates,
      { type: 'separator' },
      settings,
      { type: 'separator' },
      { role: 'services' },
      { type: 'separator' },
      { role: 'hide' },
      { role: 'hideOthers' },
      { role: 'unhide' },
      { type: 'separator' },
      { role: 'quit' },
    ],
  };
}

// Electron's editMenu role spelled out, to add Format Document.
// Its default is Shift+Alt+F everywhere: Linux editors use Ctrl+Shift+I,
// which development builds give to Toggle Developer Tools.
function editMenu(isMac: boolean, shortcutOf: ShortcutOf): MenuItemConstructorOptions {
  return {
    label: 'Edit',
    submenu: [
      { role: 'undo' },
      { role: 'redo' },
      { type: 'separator' },
      { role: 'cut' },
      { role: 'copy' },
      { role: 'paste' },
      ...(isMac ? [{ role: 'pasteAndMatchStyle' } as const] : []),
      { role: 'delete' },
      { role: 'selectAll' },
      { type: 'separator' },
      command('format-document', shortcutOf),
      ...(isMac ? [{ type: 'separator' } as const, { label: 'Speech', submenu: [{ role: 'startSpeaking' }, { role: 'stopSpeaking' }] } satisfies MenuItemConstructorOptions] : []),
    ],
  };
}

/** File → Open Recent: the files, opening one, and clearing the list. */
export interface RecentFilesMenu {
  files: readonly string[];
  open: (file: string) => void;
  clear: () => void;
}

function openRecentMenu({ files, open, clear }: RecentFilesMenu): MenuItemConstructorOptions {
  const items: MenuItemConstructorOptions[] = files.map((file, index) => ({ id: `open-recent-${index}`, label: file, click: () => open(file) }));
  return {
    label: 'Open Recent',
    submenu: [
      ...(items.length > 0 ? items : [{ label: 'No Recent Files', enabled: false }]),
      { type: 'separator' },
      { id: 'clear-recent-files', label: 'Clear Recently Opened', enabled: items.length > 0, click: clear },
    ],
  };
}

/** Check for Updates…: off where the app checks nothing (development builds). */
export interface UpdatesMenu {
  enabled: boolean;
  check: () => void;
}

export interface ApplicationMenuState {
  recent: RecentFilesMenu;
  updates: UpdatesMenu;
  keybindings: Keybindings;
  /** The Word Wrap setting, ticked in View. */
  wordWrap: boolean;
  /** The output order of the shown tab, ticked in View; null when no output pane shows one. */
  outputOrder: OutputOrder | null;
  /** A shortcut is being recorded in the settings: the menu must not run what the user presses. */
  recording: boolean;
}

// Replaces Electron's default menu: View → Reload owned Cmd+R and File → Close
// Window owned Cmd+W; here they run the draft and close the draft. Settings sit
// in the app menu on macOS and in File elsewhere, as each platform expects;
// About, in the app menu on macOS and in Help elsewhere, opens the settings'
// About section, with the app's version and licenses, instead of Electron's panel;
// Check for Updates… follows it.
// Installed again whenever the recent files, the keybindings, Word Wrap or the
// output order of the shown tab change.
//
// The menu runs the commands' shortcuts, even with the focus
// in a Browser draft's page. The editor knows the same chords
// (renderer/editor/keybindings.ts): a key goes to the page first, so where
// the editor would take a chord for itself, it runs the command instead and
// the menu stays silent. Either way a command runs once.
export function installApplicationMenu({ recent, updates, keybindings, wordWrap, outputOrder, recording }: ApplicationMenuState): void {
  const isMac = process.platform === 'darwin';
  const { platform } = process;
  const shortcutOf: ShortcutOf = (id) => (recording ? undefined : acceleratorOf(chordOf(id, keybindings, platform)));
  const secondShortcutOf: ShortcutOf = (id) => (recording ? undefined : acceleratorOf(secondChordOf(id, keybindings, platform)));
  const settings = command('open-settings', shortcutOf, isMac ? 'Settings…' : 'Settings');
  const about: MenuItemConstructorOptions = { id: 'open-about', label: `About ${app.name}`, click: sendCommand('open-about') };
  const checkForUpdates: MenuItemConstructorOptions = { id: 'check-for-updates', label: 'Check for Updates…', enabled: updates.enabled, click: updates.check };
  const fileEnd: MenuItemConstructorOptions[] = isMac
    ? [{ role: 'close', accelerator: 'CmdOrCtrl+Shift+W' }]
    : [{ type: 'separator' }, settings, { type: 'separator' }, { role: 'quit' }];
  const template: MenuItemConstructorOptions[] = [
    ...(isMac ? [macAppMenu(about, checkForUpdates, settings)] : []),
    {
      label: 'File',
      submenu: [
        command('new-draft', shortcutOf),
        command('open-file', shortcutOf),
        openRecentMenu(recent),
        command('reopen-draft', shortcutOf),
        { type: 'separator' },
        command('save', shortcutOf),
        command('save-as', shortcutOf),
        { type: 'separator' },
        command('close-draft', shortcutOf),
        { type: 'separator' },
        command('choose-working-folder', shortcutOf),
        command('reset-working-folder', shortcutOf),
        ...fileEnd,
      ],
    },
    editMenu(isMac, shortcutOf),
    {
      label: 'Run',
      submenu: [
        command('run', shortcutOf),
        command('stop', shortcutOf),
        { type: 'separator' },
        command('toggle-logpoint', shortcutOf),
        command('clear-logpoints', shortcutOf),
      ],
    },
    {
      label: 'View',
      submenu: [
        command('next-draft', shortcutOf),
        command('previous-draft', shortcutOf),
        ...secondChordItems(['next-draft', 'previous-draft'], secondShortcutOf),
        {
          label: 'Go to Draft',
          submenu: [...GO_TO_DRAFT_COMMANDS.map((id) => command(id, shortcutOf)), { type: 'separator' }, command('go-to-last-draft', shortcutOf)],
        },
        { type: 'separator' },
        { ...command('toggle-word-wrap', shortcutOf), type: 'checkbox', checked: wordWrap },
        { ...command('toggle-output-order', shortcutOf), type: 'checkbox', checked: outputOrder === 'chronological', enabled: outputOrder !== null },
        { type: 'separator' },
        ...(app.isPackaged ? [] : [{ role: 'toggleDevTools' } as const]),
        { role: 'togglefullscreen' },
      ],
    },
    { role: 'windowMenu' },
    ...(isMac ? [] : [{ label: 'Help', submenu: [about, checkForUpdates] }]),
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}
