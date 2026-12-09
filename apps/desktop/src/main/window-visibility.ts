import { app } from 'electron';
import type { BrowserWindow } from 'electron';

// Automated tests must never flash windows over the user's desktop or take
// focus: a window is shown fully transparent, inactive and click-through,
// and on macOS the app stays out of the Dock. Chromium keeps rendering, so
// screenshots and frame timing still work.
export const isInvisibleWindowMode = process.env.ISKORKA_INVISIBLE_WINDOW === '1';
if (isInvisibleWindowMode && process.platform === 'darwin') app.setActivationPolicy('accessory');

export function revealWindow(window: BrowserWindow): void {
  if (!isInvisibleWindowMode) {
    window.show();
    return;
  }
  window.setOpacity(0);
  window.setIgnoreMouseEvents(true);
  window.showInactive();
}
