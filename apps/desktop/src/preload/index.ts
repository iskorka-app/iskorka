import { contextBridge, ipcRenderer } from 'electron';
import type { IpcRendererEvent } from 'electron';

import { OPEN_LICENSE_FILE_CHANNEL, OPEN_LINK_CHANNEL, THIRD_PARTY_NOTICES_CHANNEL } from '../shared/about.ts';
import type { ThirdPartyNotices } from '../shared/about.ts';
import { DRAFTS_LOAD_CHANNEL, DRAFTS_SAVE_CHANNEL, DRAFTS_SAVE_NOW_CHANNEL } from '../shared/drafts.ts';
import type { DraftsState } from '../shared/drafts.ts';
import { BEAM_CHECK_CHANNEL, BEAM_STATUS_CHANGED_CHANNEL, BEAM_STATUS_CHANNEL } from '../shared/beam.ts';
import type { BeamStatus } from '../shared/beam.ts';
import { PRETTIER_CONFIG_CHANNEL } from '../shared/formatting.ts';
import {
  SNIPPETS_CHANGED_CHANNEL,
  SNIPPETS_EXPORT_CHANNEL,
  SNIPPETS_IMPORT_CHANNEL,
  SNIPPETS_LIST_CHANNEL,
  SNIPPET_CREATE_CHANNEL,
  SNIPPET_DELETE_CHANNEL,
  SNIPPET_UPDATE_CHANNEL,
} from '../shared/snippets.ts';
import type { Snippet, SnippetsExportResult, SnippetsImportResult, SnippetsResult } from '../shared/snippets.ts';
import type { PrettierConfig } from '../shared/formatting.ts';
import { GLEAM_EDITOR_COMPLETE_CHANNEL, GLEAM_EDITOR_DEFINITION_CHANNEL, GLEAM_EDITOR_HOVER_CHANNEL, GLEAM_EDITOR_SIGNATURE_CHANNEL, GLEAM_FORMAT_CHANNEL } from '../shared/gleam-editor.ts';
import type { EditorCompletion, EditorDefinition, EditorHover, EditorSignature, GleamFormatResult } from '../shared/gleam-editor.ts';
import {
  APP_INFO_CHANNEL,
  APP_MENU_CHANNEL,
  FULL_SCREEN_CHANNEL,
  INITIAL_THEME_ARGUMENT,
  ARROW_CURSOR_ARGUMENT,
  NATIVE_APPEARANCE_CHANNEL,
  TITLE_BAR_COLORS_CHANNEL,
  CHOOSE_FOLDER_CHANNEL,
  CLIPBOARD_WRITE_CHANNEL,
  ENGINE_CONNECT_CHANNEL,
  ENGINE_DISCONNECT_CHANNEL,
  ENGINE_PORT_CHANNEL,
  ENGINE_PORT_MESSAGE,
  MENU_COMMAND_CHANNEL,
  MENU_OUTPUT_ORDER_CHANNEL,
  SHORTCUT_RECORDING_CHANNEL,
  RUNNER_VIEW_CHANNEL,
} from '../shared/ipc.ts';
import type { AppInfo, EnginePortAnswer, EnginePortMessage, IskorkaApi, MenuCommand } from '../shared/ipc.ts';
import {
  ENVIRONMENT_KEEP_IN_MEMORY_CHANNEL,
  ENVIRONMENT_REMOVE_CHANNEL,
  ENVIRONMENT_REVEAL_CHANNEL,
  ENVIRONMENT_SET_CHANNEL,
  ENVIRONMENT_STATUS_CHANNEL,
} from '../shared/environment.ts';
import type { EnvironmentStatus } from '../shared/environment.ts';
import {
  PACKAGES_CHANGED_CHANNEL,
  PACKAGES_INSTALL_CHANNEL,
  PACKAGES_LIST_CHANNEL,
  PACKAGES_REMOVE_CHANNEL,
  PACKAGES_SEARCH_CHANNEL,
  PACKAGES_TYPES_CHANNEL,
  PACKAGES_VERSIONS_CHANNEL,
} from '../shared/packages.ts';
import type { InstalledPackage, PackageSearchResult, PackageTypes, PackageVersionsResult, PackagesResult } from '../shared/packages.ts';
import {
  GLEAM_PACKAGES_CHANGED_CHANNEL,
  GLEAM_PACKAGES_INSTALL_CHANNEL,
  GLEAM_PACKAGES_LIST_CHANNEL,
  GLEAM_PACKAGES_PROGRESS_CHANNEL,
  GLEAM_PACKAGES_REMOVE_CHANNEL,
  GLEAM_PACKAGES_SEARCH_CHANNEL,
  GLEAM_PACKAGES_VERSIONS_CHANNEL,
} from '../shared/gleam-packages.ts';
import type { GleamPackage, GleamPackagesProgress, GleamPackagesResult, GleamSearchResult, GleamVersionsResult } from '../shared/gleam-packages.ts';
import {
  CONFIRM_UNSAVED_CHANNEL,
  DRAFT_FOLDER_MOVE_CHANNEL,
  FILES_OPENED_CHANNEL,
  RECENT_FILES_CHANGED_CHANNEL,
  RECENT_FILES_CHANNEL,
  RECENT_FILE_OPEN_CHANNEL,
  FILE_CHANGED_CHANNEL,
  FILE_OPEN_CHANNEL,
  FILE_REMOVED_CHANNEL,
  FILE_WATCH_CHANNEL,
  FILE_SAVE_AS_CHANNEL,
  FILE_SAVE_CHANNEL,
  WINDOW_BEFORE_CLOSE_CHANNEL,
  WINDOW_CLOSE_ANSWER_CHANNEL,
} from '../shared/files.ts';
import type { FolderMoveResult, OpenedFile, SaveResult, UnsavedChoice } from '../shared/files.ts';
import { SETTINGS_LOAD_CHANNEL, SETTINGS_SAVE_CHANNEL } from '../shared/settings.ts';
import type { Settings } from '../shared/settings.ts';
import { UPDATE_DISMISS_CHANNEL, UPDATE_NOTICE_CHANGED_CHANNEL, UPDATE_NOTICE_CHANNEL, UPDATE_RESTART_CHANNEL } from '../shared/updates.ts';
import type { UpdateNotice } from '../shared/updates.ts';
import { MAIN_ERROR_DISMISS_CHANNEL, MAIN_ERROR_NOTICE_CHANGED_CHANNEL, MAIN_ERROR_NOTICE_CHANNEL } from '../shared/main-errors.ts';
import type { MainErrorNotice } from '../shared/main-errors.ts';

// MessagePorts cannot cross contextBridge; the documented way to reach the
// main world of a context-isolated page is window.postMessage with transfer.
ipcRenderer.on(ENGINE_PORT_CHANNEL, (event, answer: EnginePortAnswer) => {
  const message: EnginePortMessage = { type: ENGINE_PORT_MESSAGE, ...answer };
  window.postMessage(message, '*', event.ports);
});

const api: IskorkaApi = {
  getAppInfo: () => ipcRenderer.invoke(APP_INFO_CHANNEL) as Promise<AppInfo>,
  loadDrafts: () => ipcRenderer.invoke(DRAFTS_LOAD_CHANNEL) as Promise<DraftsState>,
  saveDrafts: (state) => ipcRenderer.send(DRAFTS_SAVE_CHANNEL, state),
  saveDraftsNow: (state) => {
    ipcRenderer.sendSync(DRAFTS_SAVE_NOW_CHANNEL, state);
  },
  loadSettings: () => ipcRenderer.invoke(SETTINGS_LOAD_CHANNEL) as Promise<Settings>,
  saveSettings: (settings) => ipcRenderer.send(SETTINGS_SAVE_CHANNEL, settings),
  connectEngine: (draftId, workingDirectory, environment, requestId) => ipcRenderer.send(ENGINE_CONNECT_CHANNEL, draftId, workingDirectory, environment, requestId),
  chooseFolder: () => ipcRenderer.invoke(CHOOSE_FOLDER_CHANNEL) as Promise<string | null>,
  openFiles: () => ipcRenderer.invoke(FILE_OPEN_CHANNEL) as Promise<OpenedFile[]>,
  saveFile: (path, code) => ipcRenderer.invoke(FILE_SAVE_CHANNEL, path, code) as Promise<SaveResult>,
  saveFileAs: (suggestedPath, code) => ipcRenderer.invoke(FILE_SAVE_AS_CHANNEL, suggestedPath, code) as Promise<SaveResult>,
  confirmUnsaved: (fileName) => ipcRenderer.invoke(CONFIRM_UNSAVED_CHANNEL, fileName) as Promise<UnsavedChoice>,
  onBeforeClose: (listener) => {
    const handler = (): void => listener();
    ipcRenderer.on(WINDOW_BEFORE_CLOSE_CHANNEL, handler);
    return () => ipcRenderer.removeListener(WINDOW_BEFORE_CLOSE_CHANNEL, handler);
  },
  answerClose: (close) => ipcRenderer.send(WINDOW_CLOSE_ANSWER_CHANNEL, close),
  watchFiles: (paths) => ipcRenderer.send(FILE_WATCH_CHANNEL, [...paths]),
  recentFiles: () => ipcRenderer.invoke(RECENT_FILES_CHANNEL) as Promise<readonly string[]>,
  onRecentFilesChange: (listener) => {
    const handler = (_event: IpcRendererEvent, files: readonly string[]): void => listener(files);
    ipcRenderer.on(RECENT_FILES_CHANGED_CHANNEL, handler);
    return () => ipcRenderer.removeListener(RECENT_FILES_CHANGED_CHANNEL, handler);
  },
  openRecentFile: (path) => ipcRenderer.invoke(RECENT_FILE_OPEN_CHANNEL, path) as Promise<OpenedFile | null>,
  onFilesOpened: (listener) => {
    const handler = (_event: IpcRendererEvent, files: readonly OpenedFile[]): void => listener(files);
    ipcRenderer.on(FILES_OPENED_CHANNEL, handler);
    return () => ipcRenderer.removeListener(FILES_OPENED_CHANNEL, handler);
  },
  listSnippets: () => ipcRenderer.invoke(SNIPPETS_LIST_CHANNEL) as Promise<Snippet[]>,
  onSnippetsChange: (listener) => {
    const handler = (_event: IpcRendererEvent, snippets: Snippet[]): void => listener(snippets);
    ipcRenderer.on(SNIPPETS_CHANGED_CHANNEL, handler);
    return () => ipcRenderer.removeListener(SNIPPETS_CHANGED_CHANNEL, handler);
  },
  createSnippet: (fields) => ipcRenderer.invoke(SNIPPET_CREATE_CHANNEL, fields) as Promise<SnippetsResult>,
  updateSnippet: (id, name, description) => ipcRenderer.invoke(SNIPPET_UPDATE_CHANNEL, id, name, description) as Promise<SnippetsResult>,
  deleteSnippet: (id, name) => ipcRenderer.invoke(SNIPPET_DELETE_CHANNEL, id, name) as Promise<boolean>,
  setRecordingShortcut: (recording) => ipcRenderer.send(SHORTCUT_RECORDING_CHANNEL, recording),
  setMenuOutputOrder: (order) => ipcRenderer.send(MENU_OUTPUT_ORDER_CHANNEL, order),
  beamStatus: () => ipcRenderer.invoke(BEAM_STATUS_CHANNEL) as Promise<BeamStatus>,
  checkBeam: () => ipcRenderer.invoke(BEAM_CHECK_CHANNEL) as Promise<BeamStatus>,
  onBeamStatusChange: (listener) => {
    const handler = (_event: IpcRendererEvent, status: BeamStatus): void => listener(status);
    ipcRenderer.on(BEAM_STATUS_CHANGED_CHANNEL, handler);
    return () => ipcRenderer.removeListener(BEAM_STATUS_CHANGED_CHANNEL, handler);
  },
  exportSnippets: () => ipcRenderer.invoke(SNIPPETS_EXPORT_CHANNEL) as Promise<SnippetsExportResult | null>,
  importSnippets: () => ipcRenderer.invoke(SNIPPETS_IMPORT_CHANNEL) as Promise<SnippetsImportResult | null>,
  prettierConfig: (draftId, folder, fileName) => ipcRenderer.invoke(PRETTIER_CONFIG_CHANNEL, draftId, folder, fileName) as Promise<PrettierConfig>,
  offerDraftFolderMove: (draftId, targetFolder) => ipcRenderer.invoke(DRAFT_FOLDER_MOVE_CHANNEL, draftId, targetFolder) as Promise<FolderMoveResult | null>,
  onFileChanged: (listener) => {
    const handler = (_event: IpcRendererEvent, path: string, code: string): void => listener(path, code);
    ipcRenderer.on(FILE_CHANGED_CHANNEL, handler);
    return () => ipcRenderer.removeListener(FILE_CHANGED_CHANNEL, handler);
  },
  onFileRemoved: (listener) => {
    const handler = (_event: IpcRendererEvent, path: string): void => listener(path);
    ipcRenderer.on(FILE_REMOVED_CHANNEL, handler);
    return () => ipcRenderer.removeListener(FILE_REMOVED_CHANNEL, handler);
  },
  initialThemeId: process.argv.find((argument) => argument.startsWith(INITIAL_THEME_ARGUMENT))?.slice(INITIAL_THEME_ARGUMENT.length),
  setNativeAppearance: (appearance) => ipcRenderer.send(NATIVE_APPEARANCE_CHANNEL, appearance),
  platform: process.platform,
  arrowCursorOnly: process.argv.includes(ARROW_CURSOR_ARGUMENT),
  setTitleBarColors: (background, foreground) => ipcRenderer.send(TITLE_BAR_COLORS_CHANNEL, background, foreground),
  openAppMenu: (x, y) => ipcRenderer.send(APP_MENU_CHANNEL, x, y),
  onFullScreenChange: (listener) => {
    const handler = (_event: IpcRendererEvent, fullScreen: boolean): void => listener(fullScreen);
    ipcRenderer.on(FULL_SCREEN_CHANNEL, handler);
    return () => ipcRenderer.removeListener(FULL_SCREEN_CHANNEL, handler);
  },
  disconnectEngine: (draftId) => ipcRenderer.send(ENGINE_DISCONNECT_CHANNEL, draftId),
  placeWebView: (draftId, bounds) => ipcRenderer.send(RUNNER_VIEW_CHANNEL, draftId, bounds),
  environmentStatus: () => ipcRenderer.invoke(ENVIRONMENT_STATUS_CHANNEL) as Promise<EnvironmentStatus>,
  revealVariable: (name) => ipcRenderer.invoke(ENVIRONMENT_REVEAL_CHANNEL, name) as Promise<string | null>,
  setVariable: (name, value) => ipcRenderer.invoke(ENVIRONMENT_SET_CHANNEL, name, value) as Promise<EnvironmentStatus>,
  removeVariable: (name) => ipcRenderer.invoke(ENVIRONMENT_REMOVE_CHANNEL, name) as Promise<EnvironmentStatus>,
  keepEnvironmentInMemory: (keepInMemory) => ipcRenderer.invoke(ENVIRONMENT_KEEP_IN_MEMORY_CHANNEL, keepInMemory) as Promise<EnvironmentStatus>,
  copyText: (text) => ipcRenderer.send(CLIPBOARD_WRITE_CHANNEL, text),
  listPackages: () => ipcRenderer.invoke(PACKAGES_LIST_CHANNEL) as Promise<PackagesResult>,
  installPackages: (specs) => ipcRenderer.invoke(PACKAGES_INSTALL_CHANNEL, specs) as Promise<PackagesResult>,
  removePackages: (names) => ipcRenderer.invoke(PACKAGES_REMOVE_CHANNEL, names) as Promise<PackagesResult>,
  searchPackages: (text) => ipcRenderer.invoke(PACKAGES_SEARCH_CHANNEL, text) as Promise<PackageSearchResult>,
  packageVersions: (name) => ipcRenderer.invoke(PACKAGES_VERSIONS_CHANNEL, name) as Promise<PackageVersionsResult>,
  packageTypes: (draftId, workingDirectory, specifier) =>
    ipcRenderer.invoke(PACKAGES_TYPES_CHANNEL, draftId, workingDirectory, specifier) as Promise<PackageTypes>,
  listGleamPackages: () => ipcRenderer.invoke(GLEAM_PACKAGES_LIST_CHANNEL) as Promise<GleamPackagesResult>,
  installGleamPackages: (specs) => ipcRenderer.invoke(GLEAM_PACKAGES_INSTALL_CHANNEL, specs) as Promise<GleamPackagesResult>,
  removeGleamPackages: (names) => ipcRenderer.invoke(GLEAM_PACKAGES_REMOVE_CHANNEL, names) as Promise<GleamPackagesResult>,
  searchGleamPackages: (text) => ipcRenderer.invoke(GLEAM_PACKAGES_SEARCH_CHANNEL, text) as Promise<GleamSearchResult>,
  gleamPackageVersions: (name) => ipcRenderer.invoke(GLEAM_PACKAGES_VERSIONS_CHANNEL, name) as Promise<GleamVersionsResult>,
  completeGleam: (request) => ipcRenderer.invoke(GLEAM_EDITOR_COMPLETE_CHANNEL, request) as Promise<EditorCompletion[]>,
  hoverGleam: (request) => ipcRenderer.invoke(GLEAM_EDITOR_HOVER_CHANNEL, request) as Promise<EditorHover | null>,
  gleamDefinition: (request) => ipcRenderer.invoke(GLEAM_EDITOR_DEFINITION_CHANNEL, request) as Promise<EditorDefinition | null>,
  gleamSignature: (request) => ipcRenderer.invoke(GLEAM_EDITOR_SIGNATURE_CHANNEL, request) as Promise<EditorSignature | null>,
  formatGleam: (code) => ipcRenderer.invoke(GLEAM_FORMAT_CHANNEL, code) as Promise<GleamFormatResult>,
  onGleamPackagesChange: (listener) => {
    const handler = (_event: IpcRendererEvent, installed: GleamPackage[]): void => listener(installed);
    ipcRenderer.on(GLEAM_PACKAGES_CHANGED_CHANNEL, handler);
    return () => ipcRenderer.removeListener(GLEAM_PACKAGES_CHANGED_CHANNEL, handler);
  },
  onGleamPackagesProgress: (listener) => {
    const handler = (_event: IpcRendererEvent, progress: GleamPackagesProgress | null): void => listener(progress);
    ipcRenderer.on(GLEAM_PACKAGES_PROGRESS_CHANNEL, handler);
    return () => ipcRenderer.removeListener(GLEAM_PACKAGES_PROGRESS_CHANNEL, handler);
  },
  onPackagesChange: (listener) => {
    const handler = (_event: IpcRendererEvent, installed: InstalledPackage[]): void => listener(installed);
    ipcRenderer.on(PACKAGES_CHANGED_CHANNEL, handler);
    return () => ipcRenderer.removeListener(PACKAGES_CHANGED_CHANNEL, handler);
  },
  onMenuCommand: (listener) => {
    const handler = (_event: IpcRendererEvent, command: MenuCommand): void => listener(command);
    ipcRenderer.on(MENU_COMMAND_CHANNEL, handler);
    return () => ipcRenderer.removeListener(MENU_COMMAND_CHANNEL, handler);
  },
  thirdPartyNotices: () => ipcRenderer.invoke(THIRD_PARTY_NOTICES_CHANNEL) as Promise<ThirdPartyNotices>,
  openLink: (url) => ipcRenderer.send(OPEN_LINK_CHANNEL, url),
  openLicenseFile: (file) => ipcRenderer.send(OPEN_LICENSE_FILE_CHANNEL, file),
  updateNotice: () => ipcRenderer.invoke(UPDATE_NOTICE_CHANNEL) as Promise<UpdateNotice | null>,
  onUpdateNoticeChange: (listener) => {
    const handler = (_event: IpcRendererEvent, notice: UpdateNotice | null): void => listener(notice);
    ipcRenderer.on(UPDATE_NOTICE_CHANGED_CHANNEL, handler);
    return () => ipcRenderer.removeListener(UPDATE_NOTICE_CHANGED_CHANNEL, handler);
  },
  restartToUpdate: () => ipcRenderer.send(UPDATE_RESTART_CHANNEL),
  dismissUpdateNotice: () => ipcRenderer.send(UPDATE_DISMISS_CHANNEL),
  mainErrorNotice: () => ipcRenderer.invoke(MAIN_ERROR_NOTICE_CHANNEL) as Promise<MainErrorNotice | null>,
  onMainErrorNoticeChange: (listener) => {
    const handler = (_event: IpcRendererEvent, notice: MainErrorNotice | null): void => listener(notice);
    ipcRenderer.on(MAIN_ERROR_NOTICE_CHANGED_CHANNEL, handler);
    return () => ipcRenderer.removeListener(MAIN_ERROR_NOTICE_CHANGED_CHANNEL, handler);
  },
  dismissMainErrorNotice: () => ipcRenderer.send(MAIN_ERROR_DISMISS_CHANNEL),
};

contextBridge.exposeInMainWorld('iskorka', api);
