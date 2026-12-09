export const APP_SCHEME = 'app';
export const APP_HOST = 'renderer';

/**
 * Whether a frame URL belongs to our own UI: the built renderer on the app://
 * scheme, or the dev server in `electron-vite dev`. Everything else (a page
 * the app navigated to by mistake, a foreign iframe) must not reach IPC.
 */
export function isTrustedFrameUrl(frameUrl: string, devServerUrl: string | undefined): boolean {
  let url: URL;
  try {
    url = new URL(frameUrl);
  } catch {
    return false;
  }
  if (url.protocol === `${APP_SCHEME}:` && url.host === APP_HOST) return true;
  return devServerUrl !== undefined && url.origin === new URL(devServerUrl).origin;
}
