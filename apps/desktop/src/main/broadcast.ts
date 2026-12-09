import { BrowserWindow } from 'electron';

/** Sends to the page of every window; a window that is closing (its page already gone) is skipped, not an error. */
export function sendToAllWindows(channel: string, ...args: unknown[]): void {
  for (const window of BrowserWindow.getAllWindows()) {
    if (!window.isDestroyed() && !window.webContents.isDestroyed()) window.webContents.send(channel, ...args);
  }
}
