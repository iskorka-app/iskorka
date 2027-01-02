// First: its error listeners must be in place before any other module runs.
import { guardedOn, logMainError, markStarted, registerMainErrorsIpc, reportMainError } from './main-errors.ts';

import { BrowserWindow, Menu, app, clipboard, dialog, ipcMain, nativeTheme, net, protocol, session } from 'electron';
import type { WebContents, WebFrameMain } from 'electron';
import { readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { GleamEditorService } from '@iskorka/engine-gleam/editor-service';
import { vendorLayout, vendoredPackageVersions } from '@iskorka/engine-gleam/vendor';
import type { VendorManifest } from '@iskorka/engine-gleam/vendor';
import { readPackageTypes } from '@iskorka/engine-js/package-types';

import { DRAFTS_LOAD_CHANNEL, DRAFTS_SAVE_CHANNEL, DRAFTS_SAVE_NOW_CHANNEL, MAX_PATH_LENGTH, isCodeFile, isDraftId, isEnvironment } from '../shared/drafts.ts';
import {
  CONFIRM_UNSAVED_CHANNEL,
  FILE_OPEN_CHANNEL,
  FILE_WATCH_CHANNEL,
  MAX_WATCHED_FILES,
  FILE_SAVE_AS_CHANNEL,
  FILE_SAVE_CHANNEL,
  MAX_FILE_LENGTH,
  WINDOW_BEFORE_CLOSE_CHANNEL,
  WINDOW_CLOSE_ANSWER_CHANNEL,
} from '../shared/files.ts';
import {
  DRAFT_FOLDER_MOVE_CHANNEL,
  FILES_OPENED_CHANNEL,
  RECENT_FILES_CHANGED_CHANNEL,
  RECENT_FILES_CHANNEL,
  RECENT_FILE_OPEN_CHANNEL,
} from '../shared/files.ts';
import type { FolderMoveResult, OpenedFile, SaveResult, UnsavedChoice } from '../shared/files.ts';
import { PRETTIER_CONFIG_CHANNEL } from '../shared/formatting.ts';
import type { PrettierConfig } from '../shared/formatting.ts';
import {
  SNIPPETS_CHANGED_CHANNEL,
  SNIPPETS_EXPORT_CHANNEL,
  SNIPPETS_IMPORT_CHANNEL,
  SNIPPETS_LIST_CHANNEL,
  SNIPPET_CREATE_CHANNEL,
  SNIPPET_DELETE_CHANNEL,
  SNIPPET_UPDATE_CHANNEL,
  isSnippetDescription,
  isSnippetFields,
  isSnippetName,
} from '../shared/snippets.ts';
import type { Snippet, SnippetsExportResult, SnippetsImportResult, SnippetsResult } from '../shared/snippets.ts';
import type { DraftsState } from '../shared/drafts.ts';
import {
  APP_INFO_CHANNEL,
  APP_MENU_CHANNEL,
  CHOOSE_FOLDER_CHANNEL,
  CLIPBOARD_WRITE_CHANNEL,
  ENGINE_CONNECT_CHANNEL,
  ENGINE_DISCONNECT_CHANNEL,
  RUNNER_VIEW_CHANNEL,
  ENGINE_REQUEST_ID_PATTERN,
  FULL_SCREEN_CHANNEL,
  INITIAL_THEME_ARGUMENT,
  ARROW_CURSOR_ARGUMENT,
  NATIVE_APPEARANCES,
  NATIVE_APPEARANCE_CHANNEL,
  MENU_OUTPUT_ORDER_CHANNEL,
  SHORTCUT_RECORDING_CHANNEL,
  TITLE_BAR_COLORS_CHANNEL,
  TITLE_BAR_HEIGHT,
} from '../shared/ipc.ts';
import type { NativeAppearance } from '../shared/ipc.ts';
import { SYSTEM_THEME, resolveTheme } from '../shared/themes.ts';
import type { ThemeDefinition } from '../shared/themes.ts';
import type { AppInfo, ViewBounds } from '../shared/ipc.ts';
import {
  ENVIRONMENT_KEEP_IN_MEMORY_CHANNEL,
  ENVIRONMENT_REMOVE_CHANNEL,
  ENVIRONMENT_REVEAL_CHANNEL,
  ENVIRONMENT_SET_CHANNEL,
  ENVIRONMENT_STATUS_CHANNEL,
} from '../shared/environment.ts';
import type { EnvironmentStatus } from '../shared/environment.ts';
import {
  MAX_PACKAGES_PER_REQUEST,
  MAX_SPEC_LENGTH,
  PACKAGES_CHANGED_CHANNEL,
  PACKAGES_INSTALL_CHANNEL,
  PACKAGES_LIST_CHANNEL,
  PACKAGES_REMOVE_CHANNEL,
  PACKAGES_SEARCH_CHANNEL,
  PACKAGES_TYPES_CHANNEL,
  PACKAGES_VERSIONS_CHANNEL,
} from '../shared/packages.ts';
import type { PackageSearchResult, PackageTypes, PackageVersionsResult, PackagesResult } from '../shared/packages.ts';
import { GLEAM_PACKAGES_CHANGED_CHANNEL, GLEAM_PACKAGES_PROGRESS_CHANNEL } from '../shared/gleam-packages.ts';
import { OUTPUT_ORDERS, SETTINGS_LOAD_CHANNEL, SETTINGS_SAVE_CHANNEL } from '../shared/settings.ts';
import type { Settings } from '../shared/settings.ts';
import { registerAboutIpc } from './about.ts';
import { needsArrowCursor } from './arrow-cursor.ts';
import { allowWriting, openCodeFiles, readCodeFile, saveCodeFile, saveCodeFileAs } from './code-files.ts';
import { offerDraftFolderMove } from './draft-folder-move.ts';
import { readPrettierConfig } from './prettier-config.ts';
import { SnippetStore, isSnippetId } from './snippet-store.ts';
import { BeamService } from './beam/beam-service.ts';
import { BEAM_CHECK_CHANNEL, BEAM_STATUS_CHANGED_CHANNEL, BEAM_STATUS_CHANNEL } from '../shared/beam.ts';
import type { BeamStatus, RunnerLaunch } from '../shared/beam.ts';
import { exportSnippets, importSnippets } from './snippet-transfer.ts';
import { RecentFiles } from './recent-files.ts';
import { watchFilesOf } from './file-watch.ts';
import { DraftsStore, isFolderPath, parseDraftsState } from './drafts-store.ts';
import {
  broadcastEnvironment,
  connectEngineHost,
  disconnectEngineHost,
  gleamEditorRoots,
  gleamExecutable,
  gleamPackagesRoot,
  gleamVendorRoot,
  killAllEngineHosts,
  placeRunnerPage,
  onLastGleamHostGone,
  reloadGleamPackages,
} from './engine-hosts.ts';
import { GleamPackageStore } from './gleam-packages.ts';
import type { ErlangToolchain } from './gleam-packages.ts';
import { registerGleamEditorIpc, registerGleamFormatIpc } from './gleam-editor-ipc.ts';
import { registerGleamPackagesIpc } from './gleam-packages-ipc.ts';
import { HEX_API, HexSearch } from './hex-search.ts';
import type { BeamLaunchAnswer } from './engine-hosts.ts';
import { EnvironmentStore } from './environment-store.ts';
import { electronSecrets } from './secrets.ts';
import { RUNNER_SCHEME } from '../shared/runner.ts';
import { APP_HOST, APP_SCHEME, isTrustedFrameUrl } from './trusted-sender.ts';
import { installApplicationMenu } from './menu.ts';
import type { ApplicationMenuState } from './menu.ts';
import { PackageInstaller, packageFolders } from './package-installer.ts';
import type { StoreRequest } from './package-installer.ts';
import { InvalidSettingsError, SettingsStore, parseSettings } from './settings-store.ts';
import { OLD_PROFILE_NAMES, migrateUserData } from './user-data-migration.ts';
import { sendToAllWindows } from './broadcast.ts';
import { registerUpdates } from './updates-ipc.ts';
import { revealWindow } from './window-visibility.ts';

// The built renderer is served from a privileged custom scheme instead of
// file://, so it gets a real origin and a CSP header (Electron's security
// checklist).
const APP_ENTRY_URL = `${APP_SCHEME}://${APP_HOST}/index.html`;

// Monaco injects inline styles and runs its language services in workers.
const CONTENT_SECURITY_POLICY = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "font-src 'self' data:",
  "img-src 'self' data:",
  "worker-src 'self'",
  "connect-src 'self'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join('; ');

/** Copy takes the text of one entry; anything far larger is not from the output. */
const MAX_CLIPBOARD_TEXT_LENGTH = 1_000_000;

/** Centres the macOS traffic lights in the tab bar. */
const TRAFFIC_LIGHTS = { x: 14, y: 12 };

const WINDOW_WIDTH = 1280;
const WINDOW_HEIGHT = 800;
// ready-to-show waits for the first paint, which may never come on Linux
// without a GPU (seen under xvfb in CI); after load, show the window anyway.
const SHOW_FALLBACK_DELAY_MS = 1000;

const mainDirectory = path.dirname(fileURLToPath(import.meta.url));
const rendererDirectory = path.join(mainDirectory, '../renderer');
const preloadPath = path.join(mainDirectory, '../preload/index.cjs');
// For tests only (the E2E launcher sets ISKORKA_ERRORS_TO_STDERR): a main that fails while it loads or once the app is ready.
const failStartupAt = process.env.ISKORKA_ERRORS_TO_STDERR === '1' ? process.env.ISKORKA_TEST_FAIL_STARTUP : undefined;
if (failStartupAt === 'load') throw new Error('startup failed on purpose at load');

// Set by `electron-vite dev`; absent in a built app.
const devServerUrl = process.env.ELECTRON_RENDERER_URL;
// E2E tests point the app at a throwaway profile instead of the user's data.
const userDataOverride = process.env.ISKORKA_USER_DATA_DIR;
if (userDataOverride) app.setPath('userData', userDataOverride);
else {
  // The first start as Iskorka takes the drafts, settings and packages of the profile the app had as coderunners.
  const appData = app.getPath('appData');
  const movedFrom = migrateUserData(app.getPath('userData'), OLD_PROFILE_NAMES.map((name) => path.join(appData, name)));
  if (movedFrom) console.info(`moved the app's files from ${movedFrom} to ${app.getPath('userData')}`);
}
protocol.registerSchemesAsPrivileged([
  { scheme: APP_SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true, codeCache: true } },
  // The Browser environment's pages (main/runner-pages.ts).
  { scheme: RUNNER_SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true } },
]);

function serveRenderer(): void {
  protocol.handle(APP_SCHEME, async (request) => {
    const url = new URL(request.url);
    const relativePath = decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname);
    const filePath = path.normalize(path.join(rendererDirectory, relativePath));
    if (url.host !== APP_HOST || !filePath.startsWith(rendererDirectory + path.sep)) {
      return new Response('Not found', { status: 404 });
    }
    const response = await net.fetch(pathToFileURL(filePath).href);
    const headers = new Headers(response.headers);
    headers.set('Content-Security-Policy', CONTENT_SECURITY_POLICY);
    return new Response(response.body, { status: response.status, headers });
  });
}

/** The snippets folder inside userData, unless the settings name another. */
const SNIPPETS_FOLDER = 'snippets';

function isTrustedSender(frame: WebFrameMain | null): boolean {
  return frame !== null && isTrustedFrameUrl(frame.url, devServerUrl);
}

/** Window coordinates in CSS pixels; bigger than any screen means a bug, not a window. */
const MAX_VIEW_COORDINATE = 100_000;

function isViewBounds(value: unknown): value is ViewBounds {
  if (typeof value !== 'object' || value === null) return false;
  const { x, y, width, height } = value as Record<string, unknown>;
  return [x, y, width, height].every((number) => typeof number === 'number' && Number.isFinite(number) && Math.abs(number) <= MAX_VIEW_COORDINATE) && (width as number) >= 0 && (height as number) >= 0;
}

/** A write that failed (a full disk, a read-only file) is told to the user here; the tab stays unsaved. */
function reportSaveFailure(contents: WebContents, result: SaveResult): SaveResult {
  if (result.ok || !('error' in result)) return result;
  const window = BrowserWindow.fromWebContents(contents);
  const options = { type: 'error', message: 'The file was not saved', detail: result.error } satisfies Electron.MessageBoxOptions;
  void (window ? dialog.showMessageBox(window, options) : dialog.showMessageBox(options));
  return result;
}

function isHexColor(value: unknown): value is string {
  return typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value);
}

/** A chosen working folder that still exists; anything else falls back to the draft's own folder. */
function existingFolder(value: unknown): string | undefined {
  if (!isFolderPath(value)) return undefined;
  try {
    return statSync(value).isDirectory() ? value : undefined;
  } catch {
    console.warn(`working folder ${value} is gone; the draft runs in its own folder`);
    return undefined;
  }
}

function saveDraftsFrom(drafts: DraftsStore, frame: WebFrameMain | null, channel: string, state: unknown): void {
  if (!isTrustedSender(frame)) {
    console.warn(`ignored ${channel} from an untrusted sender`);
    return;
  }
  try {
    drafts.save(parseDraftsState(state));
  } catch (error) {
    throw new Error('The drafts were not saved', { cause: error });
  }
}

function registerEnvironmentIpc(environment: EnvironmentStore, installer: PackageInstaller): void {
  const trusted = (frame: WebFrameMain | null, channel: string): void => {
    if (!isTrustedSender(frame)) throw new Error(`untrusted IPC sender for ${channel}`);
  };
  // After a change every engine host gets the new variables for its next run.
  const changed = async (change: Promise<void>): Promise<EnvironmentStatus> => {
    await change;
    broadcastEnvironment(environment.variables());
    installer.setEnvironment(environment.variables());
    return environment.status();
  };
  ipcMain.handle(ENVIRONMENT_STATUS_CHANNEL, async (event): Promise<EnvironmentStatus> => {
    trusted(event.senderFrame, ENVIRONMENT_STATUS_CHANNEL);
    await environment.load();
    return environment.status();
  });
  ipcMain.handle(ENVIRONMENT_REVEAL_CHANNEL, (event, name: unknown): string | null => {
    trusted(event.senderFrame, ENVIRONMENT_REVEAL_CHANNEL);
    return typeof name === 'string' ? (environment.reveal(name) ?? null) : null;
  });
  ipcMain.handle(ENVIRONMENT_SET_CHANNEL, (event, name: unknown, value: unknown) => {
    trusted(event.senderFrame, ENVIRONMENT_SET_CHANNEL);
    return changed(environment.load().then(() => environment.set(name, value)));
  });
  ipcMain.handle(ENVIRONMENT_REMOVE_CHANNEL, (event, name: unknown) => {
    trusted(event.senderFrame, ENVIRONMENT_REMOVE_CHANNEL);
    return changed(environment.load().then(() => (typeof name === 'string' ? environment.remove(name) : undefined)));
  });
  ipcMain.handle(ENVIRONMENT_KEEP_IN_MEMORY_CHANNEL, (event, keepInMemory: unknown) => {
    trusted(event.senderFrame, ENVIRONMENT_KEEP_IN_MEMORY_CHANNEL);
    return changed(environment.load().then(() => environment.setKeepInMemory(keepInMemory === true)));
  });
}

/** A non-empty list of short strings, as specs and package names come from the renderer; else undefined. */
function packageList(value: unknown): string[] | undefined {
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_PACKAGES_PER_REQUEST) return undefined;
  const valid = value.every((item) => typeof item === 'string' && item.trim().length > 0 && item.length <= MAX_SPEC_LENGTH);
  return valid ? (value as string[]) : undefined;
}

/** A bare package specifier, as an import names it: `pkg`, `pkg/sub`, `@scope/pkg`. */
const BARE_SPECIFIER = /^(?:@[a-z0-9][\w.-]*\/)?[a-z0-9][\w.-]*(?:\/[\w./-]*)?$/i;

function registerPackagesIpc(installer: PackageInstaller, drafts: DraftsStore): void {
  const trusted = (frame: WebFrameMain | null, channel: string): void => {
    if (!isTrustedSender(frame)) throw new Error(`untrusted IPC sender for ${channel}`);
  };
  // After a change every window hears of it: the packages panel and the editor's types.
  const change = async (request: StoreRequest): Promise<PackagesResult> => {
    const result = await installer.store(request);
    if (result.ok) sendToAllWindows(PACKAGES_CHANGED_CHANNEL, result.installed);
    return result;
  };
  const invalid: PackagesResult = { ok: false, error: { code: 'EINVALIDSPEC', message: 'Expected a list of package names.' } };
  ipcMain.handle(PACKAGES_LIST_CHANNEL, (event) => {
    trusted(event.senderFrame, PACKAGES_LIST_CHANNEL);
    return installer.store({ type: 'list' });
  });
  ipcMain.handle(PACKAGES_SEARCH_CHANNEL, (event, text: unknown): PackageSearchResult | Promise<PackageSearchResult> => {
    trusted(event.senderFrame, PACKAGES_SEARCH_CHANNEL);
    if (typeof text !== 'string' || text.trim().length === 0 || text.length > MAX_SPEC_LENGTH) {
      return { ok: false, error: { code: 'EINVALIDSEARCH', message: 'Expected search text.' } };
    }
    return installer.search(text.trim());
  });
  // Read here, not by the installer: typings are files on disk, and an install in its queue must not hold up the editor.
  ipcMain.handle(PACKAGES_TYPES_CHANNEL, (event, draftId: unknown, workingDirectory: unknown, specifier: unknown): PackageTypes | Promise<PackageTypes> => {
    trusted(event.senderFrame, PACKAGES_TYPES_CHANNEL);
    if (!isDraftId(draftId) || typeof specifier !== 'string' || specifier.length > MAX_SPEC_LENGTH || !BARE_SPECIFIER.test(specifier)) return { status: 'missing' };
    const folder = existingFolder(workingDirectory) ?? drafts.workingDirectory(draftId);
    return readPackageTypes(packageFolders(folder), specifier);
  });
  ipcMain.handle(PACKAGES_VERSIONS_CHANNEL, (event, name: unknown): PackageVersionsResult | Promise<PackageVersionsResult> => {
    trusted(event.senderFrame, PACKAGES_VERSIONS_CHANNEL);
    if (typeof name !== 'string' || name.length === 0 || name.length > MAX_SPEC_LENGTH) {
      return { ok: false, error: { code: 'EINVALIDSPEC', message: 'Expected a package name.' } };
    }
    return installer.versions(name);
  });
  ipcMain.handle(PACKAGES_INSTALL_CHANNEL, (event, specs: unknown) => {
    trusted(event.senderFrame, PACKAGES_INSTALL_CHANNEL);
    const valid = packageList(specs);
    return valid ? change({ type: 'install', specs: valid }) : invalid;
  });
  ipcMain.handle(PACKAGES_REMOVE_CHANNEL, (event, names: unknown) => {
    trusted(event.senderFrame, PACKAGES_REMOVE_CHANNEL);
    const valid = packageList(names);
    return valid ? change({ type: 'remove', names: valid }) : invalid;
  });
}

/** Gleam packages the tests take from folders, as JSON name → folder in ISKORKA_GLEAM_LOCAL_PACKAGES. */
function gleamLocalPackages(): { localPackages?: Record<string, string> } {
  const json = process.env.ISKORKA_GLEAM_LOCAL_PACKAGES;
  if (!json) return {};
  const parsed: unknown = JSON.parse(json);
  if (typeof parsed !== 'object' || parsed === null || !Object.values(parsed).every((folder) => typeof folder === 'string')) {
    throw new Error('ISKORKA_GLEAM_LOCAL_PACKAGES is not a JSON object of folders');
  }
  return { localPackages: parsed as Record<string, string> };
}

/** Reads a recent file for a tab; one that cannot be read any more leaves the list, and the user is told. */
function openRecentFile(recent: RecentFiles, file: string, window: BrowserWindow | null): OpenedFile | null {
  try {
    const code = readCodeFile(file);
    allowWriting(file);
    recent.add(file);
    return { path: file, code };
  } catch (error) {
    recent.remove(file);
    const options = { type: 'error', message: `${path.basename(file)} cannot be opened`, detail: error instanceof Error ? error.message : String(error) } satisfies Electron.MessageBoxOptions;
    void (window ? dialog.showMessageBox(window, options) : dialog.showMessageBox(options));
    return null;
  }
}

// The application menu follows the recent files, the keybindings, Word Wrap,
// the output order of the shown tab and the recording of a shortcut.
let menuState: ApplicationMenuState = {
  recent: { files: [], open: () => undefined, clear: () => undefined },
  updates: { enabled: false, check: () => undefined },
  keybindings: {},
  wordWrap: true,
  outputOrder: null,
  recording: false,
};

function updateApplicationMenu(change: Partial<ApplicationMenuState>): void {
  menuState = { ...menuState, ...change };
  installApplicationMenu(menuState);
}

/** Recent files: the list for the Drafts panel, opening from it, and the menu that follows it. */
function registerRecentFiles(recent: RecentFiles, drafts: DraftsStore): void {
  ipcMain.handle(RECENT_FILES_CHANNEL, (event): readonly string[] => {
    if (!isTrustedSender(event.senderFrame)) throw new Error(`untrusted IPC sender for ${RECENT_FILES_CHANNEL}`);
    return recent.list();
  });
  ipcMain.handle(RECENT_FILE_OPEN_CHANNEL, (event, file: unknown): OpenedFile | null => {
    if (!isTrustedSender(event.senderFrame)) throw new Error(`untrusted IPC sender for ${RECENT_FILE_OPEN_CHANNEL}`);
    if (typeof file !== 'string' || !recent.includes(file)) return null;
    return openRecentFile(recent, file, BrowserWindow.fromWebContents(event.sender));
  });
  ipcMain.handle(DRAFT_FOLDER_MOVE_CHANNEL, async (event, draftId: unknown, targetFolder: unknown): Promise<FolderMoveResult | null> => {
    if (!isTrustedSender(event.senderFrame)) throw new Error(`untrusted IPC sender for ${DRAFT_FOLDER_MOVE_CHANNEL}`);
    const target = existingFolder(targetFolder);
    if (!isDraftId(draftId) || !target) return null;
    return offerDraftFolderMove(BrowserWindow.fromWebContents(event.sender), drafts.ownFolderPath(draftId), target);
  });
  // Prettier: the config file for code named `fileName` in `folder`, or in the draft's own folder.
  ipcMain.handle(PRETTIER_CONFIG_CHANNEL, async (event, draftId: unknown, folder: unknown, fileName: unknown): Promise<PrettierConfig> => {
    if (!isTrustedSender(event.senderFrame)) throw new Error(`untrusted IPC sender for ${PRETTIER_CONFIG_CHANNEL}`);
    if (!isDraftId(draftId) || !(folder === null || isFolderPath(folder)) || typeof fileName !== 'string' || !isCodeFile(fileName) || path.basename(fileName) !== fileName) {
      throw new Error(`bad request on ${PRETTIER_CONFIG_CHANNEL}`);
    }
    return readPrettierConfig(path.join(folder ?? drafts.ownFolderPath(draftId), fileName));
  });
  const openInWindow = (file: string): void => {
    const window = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0] ?? null;
    const opened = openRecentFile(recent, file, window);
    if (opened && window) window.webContents.send(FILES_OPENED_CHANNEL, [opened]);
  };
  const updateMenu = (files: readonly string[]): void => updateApplicationMenu({ recent: { files, open: openInWindow, clear: () => recent.clear() } });
  recent.onChange((files) => {
    updateMenu(files);
    sendToAllWindows(RECENT_FILES_CHANGED_CHANNEL, files);
  });
  updateMenu(recent.list());
}

/** Snippets: the list, its changes, and creating, renaming and deleting one. */
function registerSnippets(store: SnippetStore): void {
  ipcMain.handle(SNIPPETS_LIST_CHANNEL, (event): Promise<Snippet[]> => {
    if (!isTrustedSender(event.senderFrame)) throw new Error(`untrusted IPC sender for ${SNIPPETS_LIST_CHANNEL}`);
    return store.list();
  });
  ipcMain.handle(SNIPPET_CREATE_CHANNEL, (event, fields: unknown): Promise<SnippetsResult> => {
    if (!isTrustedSender(event.senderFrame)) throw new Error(`untrusted IPC sender for ${SNIPPET_CREATE_CHANNEL}`);
    if (!isSnippetFields(fields)) throw new Error(`bad snippet on ${SNIPPET_CREATE_CHANNEL}`);
    const { name, description, language, body } = fields;
    return store.create({ name, description, language, body });
  });
  ipcMain.handle(SNIPPET_UPDATE_CHANNEL, (event, id: unknown, name: unknown, description: unknown): Promise<SnippetsResult> => {
    if (!isTrustedSender(event.senderFrame)) throw new Error(`untrusted IPC sender for ${SNIPPET_UPDATE_CHANNEL}`);
    if (!isSnippetId(id) || !isSnippetName(name) || !isSnippetDescription(description)) throw new Error(`bad request on ${SNIPPET_UPDATE_CHANNEL}`);
    return store.update(id, name, description);
  });
  ipcMain.handle(SNIPPET_DELETE_CHANNEL, async (event, id: unknown, name: unknown): Promise<boolean> => {
    if (!isTrustedSender(event.senderFrame)) throw new Error(`untrusted IPC sender for ${SNIPPET_DELETE_CHANNEL}`);
    if (!isSnippetId(id) || !isSnippetName(name)) throw new Error(`bad request on ${SNIPPET_DELETE_CHANNEL}`);
    const window = BrowserWindow.fromWebContents(event.sender);
    const options = {
      type: 'warning',
      message: `Delete the snippet “${name}”?`,
      detail: `Its file ${id} is deleted from the snippets folder.`,
      buttons: ['Delete', 'Cancel'],
      defaultId: 1,
      cancelId: 1,
    } satisfies Electron.MessageBoxOptions;
    const { response } = window ? await dialog.showMessageBox(window, options) : await dialog.showMessageBox(options);
    if (response !== 0) return false;
    const result = await store.remove(id);
    if (!result.ok) console.error(`cannot delete snippet ${id}: ${result.error}`);
    return result.ok;
  });
  // Export and import: main asks for the file and, on taken names, what to do.
  ipcMain.handle(SNIPPETS_EXPORT_CHANNEL, (event): Promise<SnippetsExportResult | null> => {
    if (!isTrustedSender(event.senderFrame)) throw new Error(`untrusted IPC sender for ${SNIPPETS_EXPORT_CHANNEL}`);
    return exportSnippets(BrowserWindow.fromWebContents(event.sender), store);
  });
  ipcMain.handle(SNIPPETS_IMPORT_CHANNEL, (event): Promise<SnippetsImportResult | null> => {
    if (!isTrustedSender(event.senderFrame)) throw new Error(`untrusted IPC sender for ${SNIPPETS_IMPORT_CHANNEL}`);
    return importSnippets(BrowserWindow.fromWebContents(event.sender), store);
  });
  store.onChange((snippets) => sendToAllWindows(SNIPPETS_CHANGED_CHANNEL, snippets));
  store.watch();
}

/**
 * The runner's sources: engines/beam of the repository, four folders up from
 * the built main (apps/desktop/out/main). A packaged app carries them in its
 * resources.
 */
function beamRunnerSources(): string {
  return app.isPackaged ? path.join(process.resourcesPath, 'beam-runner') : path.resolve(mainDirectory, '..', '..', '..', '..', 'engines', 'beam');
}

/** Finds and builds what Elixir tabs run on; set at startup. */
let beamService: BeamService | null = null;
let gleamPackageStore: GleamPackageStore | null = null;
let gleamEditor: GleamEditorService | null = null;

/** Why an Elixir tab has no runner, in the words the tab shows. */
function beamUnavailable(status: BeamStatus): string {
  if (status.state === 'missing') return status.problem === 'not-found' ? 'Elixir is not installed, or not where the app looks (Settings → Elixir)' : status.detail;
  if (status.state === 'build-failed') return `The runner did not build with Elixir ${status.toolchain.elixirVersion}: ${status.detail} (Settings → Elixir)`;
  return 'Elixir is not available';
}

/** How the host of an Elixir tab starts the runner: built now if needed. */
async function beamLaunch(): Promise<BeamLaunchAnswer> {
  if (!beamService) return { launch: null, unavailable: 'Elixir is not available yet' };
  const build = await beamService.prepare();
  return build ? { launch: build.launch } : { launch: null, unavailable: beamUnavailable(beamService.current()) };
}

/** What gleam needs to build Gleam packages for the runner's Erlang: its PATH and MIX_HOME, elixir for Mix's rebar3, and what names the toolchain. */
function erlangToolchainOf(launch: RunnerLaunch): ErlangToolchain {
  const status = beamService?.current();
  return {
    env: launch.environment ?? {},
    key: JSON.stringify([launch.command, launch.environment?.PATH ?? '']),
    ...(status?.state === 'ready' ? { elixir: status.toolchain.elixir } : {}),
  };
}

/** The Erlang toolchain, when Elixir is already found and the runner built; a package change does not set off a search. */
async function readyErlangToolchain(): Promise<ErlangToolchain | null> {
  if (beamService?.current().state !== 'ready') return null;
  const build = await beamService.prepare();
  return build ? erlangToolchainOf(build.launch) : null;
}

/**
 * How the host of a Gleam tab on the BEAM starts the runner: as an Elixir
 * tab's, after the installed packages are built for this runner's Erlang,
 * if they are not yet (installed without Elixir, or before another one).
 */
async function gleamBeamLaunch(): Promise<BeamLaunchAnswer> {
  const answer = await beamLaunch();
  if (!answer.launch || !gleamPackageStore) return answer;
  const { built, failure } = await gleamPackageStore.ensureErlang(erlangToolchainOf(answer.launch));
  if (failure !== undefined) console.warn(`the Gleam packages did not build for Erlang; Gleam tabs on the BEAM go without them:\n${failure}`);
  if (built) await reloadGleamPackages();
  return answer;
}

/** Elixir for Elixir tabs: the status for the settings and tabs, and Check Again. */
function registerBeam(beam: BeamService): void {
  ipcMain.handle(BEAM_STATUS_CHANNEL, (event): BeamStatus => {
    if (!isTrustedSender(event.senderFrame)) throw new Error(`untrusted IPC sender for ${BEAM_STATUS_CHANNEL}`);
    return beam.current();
  });
  ipcMain.handle(BEAM_CHECK_CHANNEL, async (event): Promise<BeamStatus> => {
    if (!isTrustedSender(event.senderFrame)) throw new Error(`untrusted IPC sender for ${BEAM_CHECK_CHANNEL}`);
    await beam.prepare({ fresh: true });
    return beam.current();
  });
  beam.onChange((status) => sendToAllWindows(BEAM_STATUS_CHANGED_CHANNEL, status));
}

function registerIpc(drafts: DraftsStore, settings: SettingsStore, environment: EnvironmentStore, recent: RecentFiles): void {
  ipcMain.handle(APP_INFO_CHANNEL, (event): AppInfo => {
    if (!isTrustedSender(event.senderFrame)) throw new Error(`untrusted IPC sender for ${APP_INFO_CHANNEL}`);
    return { name: app.name, version: app.getVersion(), electron: process.versions.electron, node: process.versions.node, chrome: process.versions.chrome };
  });
  ipcMain.handle(DRAFTS_LOAD_CHANNEL, (event): DraftsState => {
    if (!isTrustedSender(event.senderFrame)) throw new Error(`untrusted IPC sender for ${DRAFTS_LOAD_CHANNEL}`);
    return drafts.load();
  });
  guardedOn(DRAFTS_SAVE_CHANNEL, (event, state: unknown) => saveDraftsFrom(drafts, event.senderFrame, DRAFTS_SAVE_CHANNEL, state));
  // The renderer blocks on this channel, so it must get a reply on every path.
  guardedOn(DRAFTS_SAVE_NOW_CHANNEL, (event, state: unknown) => {
    try {
      saveDraftsFrom(drafts, event.senderFrame, DRAFTS_SAVE_NOW_CHANNEL, state);
    } finally {
      event.returnValue = null;
    }
  });
  ipcMain.handle(SETTINGS_LOAD_CHANNEL, (event): Settings => {
    if (!isTrustedSender(event.senderFrame)) throw new Error(`untrusted IPC sender for ${SETTINGS_LOAD_CHANNEL}`);
    return settings.load();
  });
  guardedOn(SETTINGS_SAVE_CHANNEL, (event, value: unknown) => {
    if (!isTrustedSender(event.senderFrame)) {
      console.warn(`ignored ${SETTINGS_SAVE_CHANNEL} from an untrusted sender`);
      return;
    }
    try {
      settings.save(parseSettings(value));
    } catch (error) {
      if (!(error instanceof InvalidSettingsError)) throw new Error('The settings were not saved', { cause: error });
      console.warn(`ignored ${SETTINGS_SAVE_CHANNEL} with invalid settings`, error);
    }
  });
  // While the settings record a shortcut, the menu must not run what the user presses.
  guardedOn(SHORTCUT_RECORDING_CHANNEL, (event, recording: unknown) => {
    if (!isTrustedSender(event.senderFrame) || typeof recording !== 'boolean') return;
    if (recording !== menuState.recording) updateApplicationMenu({ recording });
  });
  guardedOn(MENU_OUTPUT_ORDER_CHANNEL, (event, order: unknown) => {
    if (!isTrustedSender(event.senderFrame)) return;
    const outputOrder = order === null ? null : OUTPUT_ORDERS.find((known) => known === order);
    if (outputOrder !== undefined && outputOrder !== menuState.outputOrder) updateApplicationMenu({ outputOrder });
  });
  guardedOn(NATIVE_APPEARANCE_CHANNEL, (event, appearance: unknown) => {
    if (!isTrustedSender(event.senderFrame) || !NATIVE_APPEARANCES.some((known) => known === appearance)) return;
    nativeTheme.themeSource = appearance as NativeAppearance;
  });
  guardedOn(APP_MENU_CHANNEL, (event, x: unknown, y: unknown) => {
    const window = BrowserWindow.fromWebContents(event.sender);
    if (!isTrustedSender(event.senderFrame) || !window || !Number.isInteger(x) || !Number.isInteger(y)) return;
    Menu.getApplicationMenu()?.popup({ window, x: x as number, y: y as number });
  });
  guardedOn(TITLE_BAR_COLORS_CHANNEL, (event, background: unknown, foreground: unknown) => {
    if (!isTrustedSender(event.senderFrame) || !isHexColor(background) || !isHexColor(foreground)) return;
    if (process.platform === 'darwin') return;
    BrowserWindow.fromWebContents(event.sender)?.setTitleBarOverlay({ color: background, symbolColor: foreground, height: TITLE_BAR_HEIGHT });
  });
  guardedOn(CLIPBOARD_WRITE_CHANNEL, (event, text: unknown) => {
    if (!isTrustedSender(event.senderFrame) || typeof text !== 'string' || text.length > MAX_CLIPBOARD_TEXT_LENGTH) {
      console.warn(`ignored ${CLIPBOARD_WRITE_CHANNEL} from an untrusted sender or with bad text`);
      return;
    }
    clipboard.writeText(text).catch((error: unknown) => console.error('cannot copy to the clipboard', error));
  });
  guardedOn(ENGINE_CONNECT_CHANNEL, (event, draftId: unknown, workingDirectory: unknown, draftEnvironment: unknown, requestId: unknown) => {
    if (
      !isTrustedSender(event.senderFrame) ||
      !isDraftId(draftId) ||
      !isEnvironment(draftEnvironment) ||
      typeof requestId !== 'string' ||
      !ENGINE_REQUEST_ID_PATTERN.test(requestId)
    ) {
      console.warn(`ignored ${ENGINE_CONNECT_CHANNEL} from an untrusted sender or with a bad draft, environment or request id`);
      return;
    }
    connectEngineHost(event.sender, { draftId, requestId }, {
      runsIn: draftEnvironment,
      workingDirectory: () => existingFolder(workingDirectory) ?? drafts.workingDirectory(draftId),
      environment: () => environment.load().then(() => environment.variables()),
      beamLaunch: draftEnvironment === 'gleam-beam' ? gleamBeamLaunch : beamLaunch,
    });
  });
  ipcMain.handle(FILE_OPEN_CHANNEL, async (event): Promise<OpenedFile[]> => {
    if (!isTrustedSender(event.senderFrame)) throw new Error(`untrusted IPC sender for ${FILE_OPEN_CHANNEL}`);
    const opened = await openCodeFiles(BrowserWindow.fromWebContents(event.sender));
    for (const { path: file } of opened) recent.add(file);
    return opened;
  });
  ipcMain.handle(FILE_SAVE_CHANNEL, (event, file: unknown, code: unknown): SaveResult => {
    if (!isTrustedSender(event.senderFrame)) throw new Error(`untrusted IPC sender for ${FILE_SAVE_CHANNEL}`);
    if (!isFolderPath(file) || typeof code !== 'string' || code.length > MAX_FILE_LENGTH) return { ok: false, error: 'bad file or code' };
    return reportSaveFailure(event.sender, saveCodeFile(file, code));
  });
  ipcMain.handle(FILE_SAVE_AS_CHANNEL, async (event, suggestedPath: unknown, code: unknown): Promise<SaveResult> => {
    if (!isTrustedSender(event.senderFrame)) throw new Error(`untrusted IPC sender for ${FILE_SAVE_AS_CHANNEL}`);
    if (typeof suggestedPath !== 'string' || suggestedPath.length > MAX_PATH_LENGTH || typeof code !== 'string' || code.length > MAX_FILE_LENGTH) {
      return { ok: false, error: 'bad name or code' };
    }
    const result = reportSaveFailure(event.sender, await saveCodeFileAs(BrowserWindow.fromWebContents(event.sender), suggestedPath, code));
    if (result.ok) recent.add(result.path);
    return result;
  });
  ipcMain.handle(CONFIRM_UNSAVED_CHANNEL, async (event, fileName: unknown): Promise<UnsavedChoice> => {
    if (!isTrustedSender(event.senderFrame)) throw new Error(`untrusted IPC sender for ${CONFIRM_UNSAVED_CHANNEL}`);
    const name = typeof fileName === 'string' ? fileName.slice(0, MAX_PATH_LENGTH) : 'this file';
    const options = {
      type: 'warning',
      message: `Do you want to save the changes you made to ${name}?`,
      detail: "Your changes will be lost if you don't save them.",
      buttons: ['Save', "Don't Save", 'Cancel'],
      defaultId: 0,
      cancelId: 2,
    } satisfies Electron.MessageBoxOptions;
    const window = BrowserWindow.fromWebContents(event.sender);
    const { response } = window ? await dialog.showMessageBox(window, options) : await dialog.showMessageBox(options);
    return response === 0 ? 'save' : response === 1 ? 'discard' : 'cancel';
  });
  guardedOn(FILE_WATCH_CHANNEL, (event, paths: unknown) => {
    if (!isTrustedSender(event.senderFrame) || !Array.isArray(paths) || paths.length > MAX_WATCHED_FILES) return;
    watchFilesOf(event.sender, paths.filter((file): file is string => isFolderPath(file) && isCodeFile(file)));
  });
  guardedOn(WINDOW_CLOSE_ANSWER_CHANNEL, (event, close: unknown) => {
    if (!isTrustedSender(event.senderFrame)) return;
    const window = BrowserWindow.fromWebContents(event.sender);
    if (!window) return;
    if (close !== true) {
      // Cancelled for a tab: the window stays, and so does the app.
      quitting = false;
      return;
    }
    closingConfirmed.add(window.id);
    window.close();
    if (quitting) app.quit();
  });
  ipcMain.handle(CHOOSE_FOLDER_CHANNEL, async (event): Promise<string | null> => {
    if (!isTrustedSender(event.senderFrame)) throw new Error(`untrusted IPC sender for ${CHOOSE_FOLDER_CHANNEL}`);
    const window = BrowserWindow.fromWebContents(event.sender);
    const options = { title: 'Working folder of the draft', properties: ['openDirectory', 'createDirectory'] } satisfies Electron.OpenDialogOptions;
    const result = window ? await dialog.showOpenDialog(window, options) : await dialog.showOpenDialog(options);
    return result.canceled ? null : (result.filePaths[0] ?? null);
  });
  guardedOn(RUNNER_VIEW_CHANNEL, (event, draftId: unknown, bounds: unknown) => {
    if (!isTrustedSender(event.senderFrame) || !isDraftId(draftId) || (bounds !== null && !isViewBounds(bounds))) {
      console.warn(`ignored ${RUNNER_VIEW_CHANNEL} from an untrusted sender or with bad bounds`);
      return;
    }
    placeRunnerPage(event.sender, draftId, bounds);
  });
  guardedOn(ENGINE_DISCONNECT_CHANNEL, (event, draftId: unknown) => {
    if (!isTrustedSender(event.senderFrame) || !isDraftId(draftId)) return;
    disconnectEngineHost(event.sender, draftId);
  });
}

function lockDownWebContents(): void {
  app.on('web-contents-created', (_event, contents) => {
    contents.on('will-navigate', (event) => event.preventDefault());
    contents.on('will-attach-webview', (event) => event.preventDefault());
    contents.setWindowOpenHandler(() => ({ action: 'deny' }));
  });
}

// The window opens in its theme: the background is painted before the page,
// and the page gets the theme id before its first render.
function initialTheme(settings: SettingsStore): ThemeDefinition {
  const choice = settings.load();
  if (choice.theme !== SYSTEM_THEME) nativeTheme.themeSource = resolveTheme(choice, false).kind;
  return resolveTheme(choice, nativeTheme.shouldUseDarkColors);
}

function createWindow(theme: ThemeDefinition): void {
  const window = new BrowserWindow({
    width: WINDOW_WIDTH,
    height: WINDOW_HEIGHT,
    show: false,
    title: app.name,
    backgroundColor: theme.palette.background,
    // No system frame: the tab bar is the title bar. macOS
    // keeps its traffic lights inside it; Windows and Linux draw their window
    // controls over its right end, in the theme's colours.
    ...(process.platform === 'darwin'
      ? { titleBarStyle: 'hiddenInset' as const, trafficLightPosition: TRAFFIC_LIGHTS }
      : {
          titleBarStyle: 'hidden' as const,
          titleBarOverlay: { color: theme.palette.surface, symbolColor: theme.palette.foreground, height: TITLE_BAR_HEIGHT },
        }),
    webPreferences: {
      additionalArguments: [
        `${INITIAL_THEME_ARGUMENT}${theme.id}`,
        ...(needsArrowCursor(process.platform, process.getSystemVersion(), process.env.ISKORKA_ARROW_CURSOR) ? [ARROW_CURSOR_ARGUMENT] : []),
      ],
      preload: preloadPath,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webSecurity: true,
      spellcheck: false,
    },
  });
  window.once('ready-to-show', () => revealWindow(window));
  window.once('show', () => startUpdateChecks());
  // Unsaved file tabs: the window closes once the page has
  // settled each of them with the user (Save, Don't Save), and stays on Cancel.
  window.on('close', (event) => {
    // A page that is still loading or has crashed has nothing to ask about.
    if (closingConfirmed.has(window.id) || window.webContents.isCrashed() || window.webContents.isLoadingMainFrame()) return;
    event.preventDefault();
    window.webContents.send(WINDOW_BEFORE_CLOSE_CHANNEL);
  });
  window.on('closed', () => closingConfirmed.delete(window.id));
  window.on('enter-full-screen', () => window.webContents.send(FULL_SCREEN_CHANNEL, true));
  window.on('leave-full-screen', () => window.webContents.send(FULL_SCREEN_CHANNEL, false));
  window.webContents.once('did-finish-load', () => {
    setTimeout(() => {
      if (window.isDestroyed() || window.isVisible()) return;
      console.warn(`ready-to-show did not fire ${SHOW_FALLBACK_DELAY_MS} ms after load; showing the window anyway`);
      revealWindow(window);
    }, SHOW_FALLBACK_DELAY_MS);
  });
  window.loadURL(devServerUrl ?? APP_ENTRY_URL).catch((error: unknown) => reportMainError(new Error('The window did not load', { cause: error }), 'window:load'));
}

lockDownWebContents();

/** Starts the update checks once a window shows (they start once a run); set at startup. */
let startUpdateChecks = (): void => undefined;

/** Windows whose page agreed to close; any other close first asks the page about unsaved tabs. */
const closingConfirmed = new Set<number>();
/** Set by Quit: once the page agrees, the window closes and the app quits. */
let quitting = false;
app.on('before-quit', () => {
  quitting = true;
});

let packageInstaller: PackageInstaller | undefined;

void app.whenReady().then(() => {
  session.defaultSession.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  if (failStartupAt === 'ready') throw new Error('startup failed on purpose at ready');
  serveRenderer();
  const environment = new EnvironmentStore(app.getPath('userData'), electronSecrets);
  environment.load().catch((error: unknown) => reportMainError(new Error('The environment variables were not loaded', { cause: error }), 'environment:load'));
  const settings = new SettingsStore(app.getPath('userData'));
  const draftsStore = new DraftsStore(app.getPath('userData'));
  const recent = new RecentFiles(app.getPath('userData'));
  registerIpc(draftsStore, settings, environment, recent);
  registerAboutIpc(mainDirectory, isTrustedSender);
  registerMainErrorsIpc(isTrustedSender);
  // Updates: checked from launch while the setting allows (read at each check); Check for Updates… asks at any time.
  const updates = registerUpdates(isTrustedSender);
  startUpdateChecks = () => updates.start(() => settings.load().checkForUpdates);
  menuState = { ...menuState, keybindings: settings.load().keybindings, wordWrap: settings.load().wordWrap, updates: { enabled: updates.checks, check: () => void updates.check({ manual: true }) } };
  registerRecentFiles(recent, draftsStore);
  // The snippets folder is a setting; a saved change moves the store there.
  const snippetsFolderOf = (saved: Settings): string => saved.snippetsFolder ?? path.join(app.getPath('userData'), SNIPPETS_FOLDER);
  const snippets = new SnippetStore(snippetsFolderOf(settings.load()));
  settings.onSave((saved) => {
    snippets.setFolder(snippetsFolderOf(saved)).catch((error: unknown) => console.error('cannot switch the snippets folder', error));
    if (JSON.stringify(saved.keybindings) !== JSON.stringify(menuState.keybindings) || saved.wordWrap !== menuState.wordWrap) {
      updateApplicationMenu({ keybindings: saved.keybindings, wordWrap: saved.wordWrap });
    }
  });
  registerSnippets(snippets);
  // Tests point the build cache at one folder for the whole run and the search at chosen folders.
  const beamFolder = path.join(app.getPath('userData'), 'beam-runner');
  const searchPath = process.env.ISKORKA_BEAM_SEARCH_PATH;
  const beam = new BeamService({
    folder: beamFolder,
    cache: process.env.ISKORKA_BEAM_RUNNER_CACHE || path.join(beamFolder, 'builds'),
    sources: beamRunnerSources(),
    // Gleam's libraries go into the runner, for Gleam tabs on the BEAM.
    gleamErlang: vendorLayout(gleamVendorRoot()).erlangModules,
    packages: path.join(app.getPath('userData'), 'elixir-packages'),
    ...(searchPath !== undefined ? { searchFolders: searchPath.split(path.delimiter).filter(Boolean) } : {}),
  });
  beamService = beam;
  beam.setConfigured(settings.load().elixirPath);
  settings.onSave((saved) => beam.setConfigured(saved.elixirPath));
  registerBeam(beam);
  const installer = new PackageInstaller(() => environment.load().then(() => environment.variables()));
  packageInstaller = installer;
  registerEnvironmentIpc(environment, installer);
  registerPackagesIpc(installer, draftsStore);
  const gleamManifest: VendorManifest = JSON.parse(readFileSync(vendorLayout(gleamVendorRoot()).manifest, 'utf8'));
  const editorService = new GleamEditorService({
    gleam: gleamExecutable(),
    folders: gleamEditorRoots(),
    packages: gleamPackagesRoot(),
    vendor: vendorLayout(gleamVendorRoot()),
    onProblem: (message) => logMainError(new Error(message), 'gleam:editor'),
  });
  gleamEditor = editorService;
  onLastGleamHostGone(() => void editorService.stop());
  registerGleamEditorIpc(editorService, isTrustedSender);
  registerGleamFormatIpc({ gleam: gleamExecutable(), vendor: vendorLayout(gleamVendorRoot()) }, isTrustedSender);
  const gleamPackages = new GleamPackageStore({
    root: gleamPackagesRoot(),
    gleam: gleamExecutable(),
    pinned: vendoredPackageVersions(gleamManifest),
    environment: () => environment.load().then(() => environment.variables()),
    ...gleamLocalPackages(),
    erlang: readyErlangToolchain,
    onProgress: (progress) => {
      // Over, with or without success: the editor reads the packages as they are now.
      if (progress === null) void editorService.packagesChanged();
      sendToAllWindows(GLEAM_PACKAGES_PROGRESS_CHANNEL, progress);
    },
  });
  gleamPackageStore = gleamPackages;
  // A build the last quit cut short is done again; Gleam tabs that ran without it run again.
  void gleamPackages.recover().then(async ({ rebuilt, failure }) => {
    if (failure !== undefined) console.warn(`the Gleam packages did not build again after an unfinished build:\n${failure}`);
    if (!rebuilt) return;
    await reloadGleamPackages();
    const listed = await gleamPackages.list();
    if (listed.ok) sendToAllWindows(GLEAM_PACKAGES_CHANGED_CHANNEL, listed.installed);
  });
  // Chromium's network stack: the system's proxy settings apply.
  const hex = new HexSearch(process.env.ISKORKA_HEX_API || HEX_API, (url, init) => net.fetch(String(url), init));
  registerGleamPackagesIpc(gleamPackages, hex, reloadGleamPackages, isTrustedSender);
  createWindow(initialTheme(settings));
  markStarted();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow(initialTheme(settings));
  });
});

app.on('will-quit', () => {
  killAllEngineHosts();
  packageInstaller?.stop();
  gleamPackageStore?.stop();
  void gleamEditor?.stop();
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
