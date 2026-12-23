import { BrowserWindow, app, ipcMain } from 'electron';
import type { IpcMainEvent, WebFrameMain } from 'electron';
import os from 'node:os';
import path from 'node:path';

import { MAIN_ERROR_DISMISS_CHANNEL, MAIN_ERROR_NOTICE_CHANGED_CHANNEL, MAIN_ERROR_NOTICE_CHANNEL } from '../shared/main-errors.ts';
import type { MainErrorNotice } from '../shared/main-errors.ts';
import { sendToAllWindows } from './broadcast.ts';
import { guarded } from './guarded.ts';
import { MainErrorReport } from './main-error-report.ts';
import { startupFailurePage } from './startup-failure-page.ts';
import { revealWindow } from './window-visibility.ts';

// The main process's last resort. Without a listener of its own, Electron
// shows an uncaught exception in a native dialog on top of everything, and an
// unhandled rejection only as a warning nobody sees. Here both go to
// userData/logs/main.log and to a quiet line in the window, and main keeps
// running. This module is the first import of main/index.ts, so its listeners
// are in place before any other module runs.

const report = new MainErrorReport({
  // A test profile counts from the start: main/index.ts points userData at it only after this module, and an error may come first.
  logFolder: () => path.join(process.env.ISKORKA_USER_DATA_DIR || app.getPath('userData'), 'logs'),
  version: app.getVersion(),
  platform: `${process.platform}-${process.arch}`,
  home: os.homedir(),
});

/** Set once main has opened its window; an error before that may have stopped it from ever opening one. */
let started = false;
let startupFailureShown = false;

const STARTUP_FAILURE_WIDTH = 640;
const STARTUP_FAILURE_HEIGHT = 420;

/** main/index.ts calls this once its window is created. */
export function markStarted(): void {
  started = true;
}

// Main failed before its window: without one, the app would be a process with
// nothing on screen. A window of its own says so, with the details, and Quit.
// It waits a turn after ready, so an error that did not stop the start (a
// rejection while the window is being made) finds the window there.
function showStartupFailure(): void {
  if (started || startupFailureShown || BrowserWindow.getAllWindows().length > 0) return;
  startupFailureShown = true;
  const window = new BrowserWindow({
    width: STARTUP_FAILURE_WIDTH,
    height: STARTUP_FAILURE_HEIGHT,
    show: false,
    title: `${app.name} could not start`,
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, spellcheck: false },
  });
  window.webContents.on('will-navigate', (event) => event.preventDefault());
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.once('ready-to-show', () => revealWindow(window));
  window.once('closed', () => app.quit());
  const details = report.notice()?.details ?? 'No details: see the log in the logs folder of the profile.';
  const page = `data:text/html;charset=utf-8,${encodeURIComponent(startupFailurePage(app.name, details))}`;
  window.loadURL(page).catch((error: unknown) => console.error('cannot show the startup failure', error));
}

// Test runs (ISKORKA_ERRORS_TO_STDERR=1, set by the E2E launcher) also get a
// marked line on stderr, which the launcher turns into a test failure.
const errorsToStderr = process.env.ISKORKA_ERRORS_TO_STDERR === '1';

/** Logs an error of main and shows it in the window; `source` says where it came from. Never throws. */
export function reportMainError(error: unknown, source: string): void {
  try {
    if (errorsToStderr) console.error(`[iskorka:uncaught] ${source}: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`);
    else console.error(`main process error (${source})`, error);
  } catch {
    // stderr itself is gone (a closed pipe): the log and the window still get it.
  }
  try {
    report.report(error, source);
  } catch (failure) {
    // A throw out of an uncaughtException listener ends the process: whatever went wrong here stays here.
    console.error('cannot report a main process error', failure);
  }
  if (!started && !startupFailureShown) {
    app
      .whenReady()
      .then(() => setImmediate(showStartupFailure))
      .catch((failure: unknown) => console.error('cannot show the startup failure', failure));
  }
}

/** Only logs an error of main that its tab shows. Never throws. */
export function logMainError(error: unknown, source: string): void {
  try {
    console.error(`main process error (${source})`, error);
  } catch {
    // stderr itself is gone (a closed pipe): the log still gets it.
  }
  report.log(error, source);
}

/**
 * ipcMain.on with the listener guarded: a listener that throws (or rejects)
 * would be an uncaught exception of main; this reports it as `ipc:<channel>`.
 */
export function guardedOn(channel: string, listener: (event: IpcMainEvent, ...args: unknown[]) => unknown): void {
  ipcMain.on(channel, guarded(`ipc:${channel}`, listener, reportMainError));
}

process.on('uncaughtException', (error) => reportMainError(error, 'uncaught'));
process.on('unhandledRejection', (reason) => reportMainError(reason, 'rejection'));

/** The line in the window: what it shows now, its changes, and Dismiss. */
export function registerMainErrorsIpc(isTrustedSender: (frame: WebFrameMain | null) => boolean): void {
  ipcMain.handle(MAIN_ERROR_NOTICE_CHANNEL, (event): MainErrorNotice | null => {
    if (!isTrustedSender(event.senderFrame)) throw new Error(`untrusted IPC sender for ${MAIN_ERROR_NOTICE_CHANNEL}`);
    return report.notice();
  });
  guardedOn(MAIN_ERROR_DISMISS_CHANNEL, (event) => {
    if (!isTrustedSender(event.senderFrame)) {
      console.warn(`ignored ${MAIN_ERROR_DISMISS_CHANNEL} from an untrusted sender`);
      return;
    }
    report.dismiss();
  });
  report.onChange((notice) => sendToAllWindows(MAIN_ERROR_NOTICE_CHANGED_CHANNEL, notice));
}
