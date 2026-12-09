import { app, ipcMain, net } from 'electron';
import type { WebFrameMain } from 'electron';

import { UPDATE_DISMISS_CHANNEL, UPDATE_NOTICE_CHANGED_CHANNEL, UPDATE_NOTICE_CHANNEL, UPDATE_RESTART_CHANNEL } from '../shared/updates.ts';
import type { UpdateNotice } from '../shared/updates.ts';
import { sendToAllWindows } from './broadcast.ts';
import { guardedOn } from './main-errors.ts';
import { UpdateService, updateMode } from './updates.ts';
import type { SelfUpdater } from './updates.ts';

/**
 * electron-updater, loaded by the first check on Windows and Linux only. It
 * reads the feed from app-update.yml, which electron-builder writes into the
 * resources from `publish`. It downloads what it finds and installs it when
 * the app quits, except a .deb: that installs through pkexec, and a password
 * prompt on a quit that was not meant to update would come out of nowhere.
 */
async function loadElectronUpdater(): Promise<SelfUpdater> {
  // A CommonJS module whose autoUpdater is a getter: an ES import finds it only on the default export.
  const { default: electronUpdater } = await import('electron-updater');
  const { autoUpdater } = electronUpdater;
  if (autoUpdater instanceof electronUpdater.DebUpdater) autoUpdater.autoInstallOnAppQuit = false;
  return autoUpdater;
}

/** The update checks and their notice: what the page shows, Restart to Update and Later. */
export function registerUpdates(isTrustedSender: (frame: WebFrameMain | null) => boolean): UpdateService {
  const updates = new UpdateService({
    mode: updateMode({ platform: process.platform, isPackaged: app.isPackaged, feed: process.env.ISKORKA_UPDATE_FEED }),
    version: app.getVersion(),
    // Chromium's network stack: the system's proxy settings apply.
    fetch: (url, init) => net.fetch(url, init),
    loadUpdater: loadElectronUpdater,
  });
  ipcMain.handle(UPDATE_NOTICE_CHANNEL, (event): UpdateNotice | null => {
    if (!isTrustedSender(event.senderFrame)) throw new Error(`untrusted IPC sender for ${UPDATE_NOTICE_CHANNEL}`);
    return updates.notice();
  });
  guardedOn(UPDATE_RESTART_CHANNEL, (event) => {
    if (!isTrustedSender(event.senderFrame)) {
      console.warn(`ignored ${UPDATE_RESTART_CHANNEL} from an untrusted sender`);
      return;
    }
    updates.restart();
  });
  guardedOn(UPDATE_DISMISS_CHANNEL, (event) => {
    if (!isTrustedSender(event.senderFrame)) {
      console.warn(`ignored ${UPDATE_DISMISS_CHANNEL} from an untrusted sender`);
      return;
    }
    updates.dismiss();
  });
  updates.onChange((notice) => sendToAllWindows(UPDATE_NOTICE_CHANGED_CHANNEL, notice));
  return updates;
}
