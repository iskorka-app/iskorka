import { BrowserWindow, app, ipcMain } from 'electron';
import type { WebFrameMain } from 'electron';
import os from 'node:os';
import path from 'node:path';

import { MAIN_ERROR_DISMISS_CHANNEL, MAIN_ERROR_NOTICE_CHANGED_CHANNEL, MAIN_ERROR_NOTICE_CHANNEL } from '../shared/main-errors.ts';
import type { MainErrorNotice } from '../shared/main-errors.ts';
import { MainErrorReport } from './main-error-report.ts';

// The main process's last resort. Without a listener of its own, Electron
// shows an uncaught exception in a native dialog on top of everything, and an
// unhandled rejection only as a warning nobody sees. Here both go to
// userData/logs/main.log and to a quiet line in the window, and main keeps
// running. This module is the first import of main/index.ts, so its listeners
// are in place before any other module runs.

const report = new MainErrorReport({
  // userData is read at each report: main/index.ts may point it at a test profile after this module loads.
  logFolder: () => path.join(app.getPath('userData'), 'logs'),
  version: app.getVersion(),
  platform: `${process.platform}-${process.arch}`,
  home: os.homedir(),
});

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
  report.report(error, source);
}

process.on('uncaughtException', (error) => reportMainError(error, 'uncaught'));
process.on('unhandledRejection', (reason) => reportMainError(reason, 'rejection'));

/** The line in the window: what it shows now, its changes, and Dismiss. */
export function registerMainErrorsIpc(isTrustedSender: (frame: WebFrameMain | null) => boolean): void {
  ipcMain.handle(MAIN_ERROR_NOTICE_CHANNEL, (event): MainErrorNotice | null => {
    if (!isTrustedSender(event.senderFrame)) throw new Error(`untrusted IPC sender for ${MAIN_ERROR_NOTICE_CHANNEL}`);
    return report.notice();
  });
  ipcMain.on(MAIN_ERROR_DISMISS_CHANNEL, (event) => {
    if (!isTrustedSender(event.senderFrame)) {
      console.warn(`ignored ${MAIN_ERROR_DISMISS_CHANNEL} from an untrusted sender`);
      return;
    }
    report.dismiss();
  });
  report.onChange((notice) => {
    for (const window of BrowserWindow.getAllWindows()) {
      if (!window.webContents.isDestroyed()) window.webContents.send(MAIN_ERROR_NOTICE_CHANGED_CHANNEL, notice);
    }
  });
}
