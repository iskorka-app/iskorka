// IPC contract between main, preload and renderer.

import type { LicenseFile, ThirdPartyNotices } from './about.ts';
import type { DraftsState, Environment } from './drafts.ts';
import type { EnvironmentStatus } from './environment.ts';
import type { FolderMoveResult, OpenedFile, SaveResult, UnsavedChoice } from './files.ts';
import type { BeamStatus } from './beam.ts';
import type { PrettierConfig } from './formatting.ts';
import type { Snippet, SnippetFields, SnippetsExportResult, SnippetsImportResult, SnippetsResult } from './snippets.ts';
import type { InstalledPackage, PackageSearchResult, PackageTypes, PackageVersionsResult, PackagesResult } from './packages.ts';
import type { GleamPackage, GleamPackagesProgress, GleamPackagesResult, GleamSearchResult, GleamVersionsResult } from './gleam-packages.ts';
import type { EditorCompletion, EditorDefinition, EditorHover, EditorSignature, GleamEditorRequest, GleamFormatResult } from './gleam-editor.ts';
import type { OutputOrder, Settings } from './settings.ts';
import type { UpdateNotice } from './updates.ts';
import type { MainErrorNotice } from './main-errors.ts';

export const APP_INFO_CHANNEL = 'app:info';
/** Renderer → main: connect a draft to its engine host (payload: draft id, chosen working folder or nothing). */
/** The renderer → main: where the web view panel shows the draft's page, or null to hide it. */
// Kept here, not in runner.ts: the page's own preload must share no module with this one.
export const RUNNER_VIEW_CHANNEL = 'runner:view';

/** A rectangle of the window's content, in CSS pixels (the window's zoom is 1). */
export interface ViewBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

export const ENGINE_CONNECT_CHANNEL = 'engine:connect';
/** Renderer → main: the draft was closed; stop its engine host (payload: draft id). */
export const ENGINE_DISCONNECT_CHANNEL = 'engine:disconnect';
/** Main → preload: carries the MessagePort of a draft's engine host. */
export const ENGINE_PORT_CHANNEL = 'engine:port';
/** Preload → main world (window.postMessage): hands the port over. */
export const ENGINE_PORT_MESSAGE = 'iskorka:engine-port';
/** Renderer → main: the native appearance (menus, scroll bars, pickers) that goes with the theme. */
export const NATIVE_APPEARANCE_CHANNEL = 'theme:native-appearance';
export const NATIVE_APPEARANCES = ['system', 'light', 'dark'] as const;
export type NativeAppearance = (typeof NATIVE_APPEARANCES)[number];
/** Renderer → main: show the application menu at a point (Windows, Linux: no menu bar in a frameless window). */
export const APP_MENU_CHANNEL = 'window:app-menu';
/** Renderer → main: colours of the window controls drawn over the tab bar (Windows, Linux). */
export const TITLE_BAR_COLORS_CHANNEL = 'window:title-bar-colors';
/** Main → renderer: the window entered or left full screen (payload: boolean). */
export const FULL_SCREEN_CHANNEL = 'window:full-screen';
/** Height of the tab bar, which is the window's title bar. */
export const TITLE_BAR_HEIGHT = 36;
/** Main → preload: the theme the window opens with, so the first paint already has it. */
export const INITIAL_THEME_ARGUMENT = '--iskorka-initial-theme=';
/** Main → preload: show only the arrow cursor (macOS 26, see main/arrow-cursor.ts). */
export const ARROW_CURSOR_ARGUMENT = '--iskorka-arrow-cursor';
/** Renderer → main: ask the user for a folder; answers its path, or null when cancelled. */
export const CHOOSE_FOLDER_CHANNEL = 'dialog:choose-folder';
/** Renderer → main: put text on the clipboard (payload: string). */
export const CLIPBOARD_WRITE_CHANNEL = 'clipboard:write-text';
/** Renderer → main: a shortcut is being recorded in the settings (true) or no longer (false). */
export const SHORTCUT_RECORDING_CHANNEL = 'menu:recording-shortcut';
/** Renderer → main: the output order of the shown tab, ticked in View (payload: OutputOrder); null when no output pane shows one. */
export const MENU_OUTPUT_ORDER_CHANNEL = 'menu:output-order';
/** Main → renderer: an application menu command. */
export const MENU_COMMAND_CHANNEL = 'menu:command';

/** Shows the draft at a place in the tab strip, counted from 1. */
export type GoToDraftCommand = `go-to-draft-${1 | 2 | 3 | 4 | 5 | 6 | 7 | 8}`;

export type MenuCommand =
  | 'run'
  | 'stop'
  | 'new-draft'
  | 'close-draft'
  | 'reopen-draft'
  | 'next-draft'
  | 'previous-draft'
  | GoToDraftCommand
  | 'go-to-last-draft'
  | 'open-settings'
  | 'toggle-logpoint'
  | 'clear-logpoints'
  | 'choose-working-folder'
  | 'reset-working-folder'
  | 'open-file'
  | 'save'
  | 'save-as'
  | 'format-document'
  | 'toggle-word-wrap'
  | 'toggle-output-order'
  /** About in the app's menu: the settings, on their About section. No shortcut, so not in the keybindings. */
  | 'open-about';

/** Why a draft has no engine: it did not start, or its process ended. */
export interface EngineFailure {
  /** A clause without a full stop; the tab says the rest (engine-port.ts, engineFailureError). */
  reason: string;
}

/**
 * Main → preload over ENGINE_PORT_CHANNEL: the port of the engine host,
 * attached, or why there is none. A failure can also follow the port: the port
 * goes out before the host has loaded, and a host can die at any time.
 */
export interface EnginePortAnswer {
  draftId: string;
  /** The connectEngine request this answers. */
  requestId: string;
  failure?: EngineFailure;
}

/** The same answer as a window message, from the preload to the page. */
export interface EnginePortMessage extends EnginePortAnswer {
  type: typeof ENGINE_PORT_MESSAGE;
}

/** Request ids come from crypto.randomUUID. */
export const ENGINE_REQUEST_ID_PATTERN = /^[0-9a-f-]{36}$/;

export interface AppInfo {
  /** The product name and version of package.json, as app.name and app.getVersion() give them. */
  name: string;
  version: string;
  electron: string;
  node: string;
  chrome: string;
}

/** API the preload exposes to the renderer as `window.iskorka`. */
export interface IskorkaApi {
  getAppInfo: () => Promise<AppInfo>;
  loadDrafts: () => Promise<DraftsState>;
  saveDrafts: (state: DraftsState) => void;
  /**
   * Saves and waits until main has written the file. Only for the last save
   * while the page unloads: an async message sent then can be lost when the
   * app quits, and the user's last edit with it.
   */
  saveDraftsNow: (state: DraftsState) => void;
  loadSettings: () => Promise<Settings>;
  saveSettings: (settings: Settings) => void;
  /**
   * Asks main for the draft's engine host, running in `workingDirectory` if
   * set (else the draft's own folder); the port arrives as an
   * EnginePortMessage window message.
   */
  connectEngine: (draftId: string, workingDirectory: string | undefined, environment: Environment, requestId: string) => void;
  /** The theme main resolved when it opened the window. */
  initialThemeId: string | undefined;
  setNativeAppearance: (appearance: NativeAppearance) => void;
  /** darwin, win32, linux: the tab bar leaves room for the window controls of each. */
  platform: string;
  /** Only the arrow cursor anywhere in the page: other cursors flicker on macOS 26 (Electron bug #54817). */
  arrowCursorOnly: boolean;
  setTitleBarColors: (background: string, foreground: string) => void;
  openAppMenu: (x: number, y: number) => void;
  onFullScreenChange: (listener: (fullScreen: boolean) => void) => () => void;
  /** The native folder picker; null when the user cancels. */
  chooseFolder: () => Promise<string | null>;
  /** File tabs: the files the user picks in the Open dialog, read; none when the dialog is cancelled. */
  openFiles: () => Promise<OpenedFile[]>;
  /** Writes a file a tab is bound to (one picked in a dialog or restored with the tab). */
  saveFile: (path: string, code: string) => Promise<SaveResult>;
  /** Asks where to save, starting from `suggestedPath` (a name, or a file with its folder), and writes there. */
  saveFileAs: (suggestedPath: string, code: string) => Promise<SaveResult>;
  /** Save / Don't Save / Cancel for a file tab with unsaved edits, asked with the platform's dialog. */
  confirmUnsaved: (fileName: string) => Promise<UnsavedChoice>;
  /** The window wants to close (closing it, or quitting); the listener settles every unsaved tab, then answers. */
  onBeforeClose: (listener: () => void) => () => void;
  /** True lets the window close (and the app quit, if it was quitting); false keeps both. */
  answerClose: (close: boolean) => void;
  /** The files of the open file tabs, to watch for changes made outside the app. */
  watchFiles: (paths: readonly string[]) => void;
  onFileChanged: (listener: (path: string, code: string) => void) => () => void;
  /** Deleted or renamed: the file is no longer where the tab says. */
  onFileRemoved: (listener: (path: string) => void) => () => void;
  /** Recent files, newest first, and their changes. */
  recentFiles: () => Promise<readonly string[]>;
  onRecentFilesChange: (listener: (files: readonly string[]) => void) => () => void;
  /** Reads a recent file for a tab; null if it cannot be read any more (it leaves the list). */
  openRecentFile: (path: string) => Promise<OpenedFile | null>;
  /** Files main opened for the page (File → Open Recent). */
  onFilesOpened: (listener: (files: readonly OpenedFile[]) => void) => () => void;
  /** After Save As of a draft: offers to move its own folder's files next to the file; null if nothing moved. */
  offerDraftFolderMove: (draftId: string, targetFolder: string) => Promise<FolderMoveResult | null>;
  /** Prettier's config file for code named `fileName` in `folder`, or in the draft's own folder when null. */
  prettierConfig: (draftId: string, folder: string | null, fileName: string) => Promise<PrettierConfig>;
  /** Snippets: the list of the snippets folder and its changes, made here or elsewhere. */
  listSnippets: () => Promise<Snippet[]>;
  onSnippetsChange: (listener: (snippets: Snippet[]) => void) => () => void;
  createSnippet: (fields: SnippetFields) => Promise<SnippetsResult>;
  /** Renames a snippet and changes its description; the body stays. */
  updateSnippet: (id: string, name: string, description: string) => Promise<SnippetsResult>;
  /** Main asks the user first; true once the snippet is gone. */
  deleteSnippet: (id: string, name: string) => Promise<boolean>;
  /** Every snippet into one file the user picks; null when they cancel. */
  exportSnippets: () => Promise<SnippetsExportResult | null>;
  /** Snippets from a file the user picks; main asks about names that are taken. Null when they cancel. */
  importSnippets: () => Promise<SnippetsImportResult | null>;
  disconnectEngine: (draftId: string) => void;
  /** Shows the Browser draft's page over this part of the window, or hides it with null. */
  placeWebView: (draftId: string, bounds: ViewBounds | null) => void;
  environmentStatus: () => Promise<EnvironmentStatus>;
  /** The value of one variable, asked for only when the user shows it. */
  revealVariable: (name: string) => Promise<string | null>;
  /** Adds a variable or replaces its value. */
  setVariable: (name: string, value: string) => Promise<EnvironmentStatus>;
  removeVariable: (name: string) => Promise<EnvironmentStatus>;
  keepEnvironmentInMemory: (keepInMemory: boolean) => Promise<EnvironmentStatus>;
  /** Copies text to the system clipboard (through main: sandboxed pages cannot reach it). */
  copyText: (text: string) => void;
  /** Installed packages of the package store. */
  listPackages: () => Promise<PackagesResult>;
  /** Installs `name`, `name@range`, `name@tag` or `name@version`; answers with the installed packages or an error. */
  installPackages: (specs: string[]) => Promise<PackagesResult>;
  removePackages: (names: string[]) => Promise<PackagesResult>;
  /** Packages in the registry whose name or description matches. */
  searchPackages: (text: string) => Promise<PackageSearchResult>;
  /** Versions and tags of a package in the registry, newest first. */
  packageVersions: (name: string) => Promise<PackageVersionsResult>;
  /** Hex packages of Gleam tabs. */
  listGleamPackages: () => Promise<GleamPackagesResult>;
  /** Installs `name` or `name@version` with `gleam add`; answers with the installed packages or gleam's text of what went wrong. */
  installGleamPackages: (specs: string[]) => Promise<GleamPackagesResult>;
  removeGleamPackages: (names: string[]) => Promise<GleamPackagesResult>;
  /** Gleam packages on Hex whose name or description matches, most downloaded first. */
  searchGleamPackages: (text: string) => Promise<GleamSearchResult>;
  /** A package's versions on Hex, newest first. */
  gleamPackageVersions: (name: string) => Promise<GleamVersionsResult>;
  /** Fires after a Gleam package change, in any window, once the compiler has the new set. */
  onGleamPackagesChange: (listener: (installed: GleamPackage[]) => void) => () => void;
  /** What can be typed at a place in a Gleam tab: names in reach, a module's functions, modules to import. */
  completeGleam: (request: GleamEditorRequest) => Promise<EditorCompletion[]>;
  /** The type and docs of the name at a place in a Gleam tab. */
  hoverGleam: (request: GleamEditorRequest) => Promise<EditorHover | null>;
  /** Where the name at a place is defined: in the same code, or in a package's source, which comes with the answer. */
  gleamDefinition: (request: GleamEditorRequest) => Promise<EditorDefinition | null>;
  /** The function whose arguments are typed at a place in a Gleam tab. */
  gleamSignature: (request: GleamEditorRequest) => Promise<EditorSignature | null>;
  /** A Gleam tab's code as `gleam format` writes it, or why it cannot be formatted. */
  formatGleam: (code: string) => Promise<GleamFormatResult>;
  /** The step the Gleam package store is at, in any window's change or a rebuild; null once it is done. */
  onGleamPackagesProgress: (listener: (progress: GleamPackagesProgress | null) => void) => () => void;
  /** Typings of the package a draft imports, from the package store or a node_modules above its working folder. */
  packageTypes: (draftId: string, workingDirectory: string | null, specifier: string) => Promise<PackageTypes>;
  /** Fires after any install or removal, in any window. */
  onPackagesChange: (listener: (installed: InstalledPackage[]) => void) => () => void;
  /** Elixir: where finding it and building the runner stand. */
  beamStatus: () => Promise<BeamStatus>;
  /** Looks for Elixir again and builds the runner if it is not built yet; answers when done. */
  checkBeam: () => Promise<BeamStatus>;
  onBeamStatusChange: (listener: (status: BeamStatus) => void) => () => void;
  /** The menu runs no shortcut while one is being recorded. */
  setRecordingShortcut: (recording: boolean) => void;
  /** The menu ticks the order of the shown tab; null turns its item off. */
  setMenuOutputOrder: (order: OutputOrder | null) => void;
  /** Subscribes to menu commands; returns an unsubscribe function. */
  onMenuCommand: (listener: (command: MenuCommand) => void) => () => void;
  /** The licenses of what the app ships from others, for Settings → About. */
  thirdPartyNotices: () => Promise<ThirdPartyNotices>;
  /** Opens an https link in the system browser; main refuses any other. */
  openLink: (url: string) => void;
  /** Opens a license file the app ships but does not show, in the default app for it. */
  openLicenseFile: (file: LicenseFile) => void;
  /** What the update notice shows now, and its changes; null for nothing. */
  updateNotice: () => Promise<UpdateNotice | null>;
  onUpdateNoticeChange: (listener: (notice: UpdateNotice | null) => void) => () => void;
  /** Quits and installs the downloaded update, then starts the new version. */
  restartToUpdate: () => void;
  /** Later: hides the notice; the same update stays hidden until the next launch. */
  dismissUpdateNotice: () => void;
  /** The error of main the window shows now, and its changes; null for none. */
  mainErrorNotice: () => Promise<MainErrorNotice | null>;
  onMainErrorNoticeChange: (listener: (notice: MainErrorNotice | null) => void) => () => void;
  /** Hides the line; the same error stays hidden if it repeats. */
  dismissMainErrorNotice: () => void;
}
