// Updates. Windows and Linux builds download a new version and install it on
// a restart (electron-updater). The Mac build has no Developer ID signature
// and cannot replace itself, so it only asks GitHub for the latest release
// and offers the command that installs it. Main checks and holds what the
// notice shows; the renderer shows it and answers it.

/** Renderer → main: the notice to show now, or null. */
export const UPDATE_NOTICE_CHANNEL = 'updates:notice';
/** Main → renderer: the notice changed (payload: UpdateNotice or null). */
export const UPDATE_NOTICE_CHANGED_CHANNEL = 'updates:notice-changed';
/** Renderer → main: quit and install the downloaded update. */
export const UPDATE_RESTART_CHANNEL = 'updates:restart';
/** Renderer → main: hide the notice; an update stays hidden until a newer one or the next launch. */
export const UPDATE_DISMISS_CHANNEL = 'updates:dismiss';

/** Installs the latest release over the installed app; running it again is how a Mac copy updates. */
export const INSTALL_COMMAND = 'curl -fsSL https://iskorka.app/install.sh | sh';

/** GitHub's API; tests replace it with a local server (ISKORKA_UPDATE_FEED). */
export const RELEASES_API = 'https://api.github.com';
/** Where releases live: the `publish` of electron-builder.yml. */
export const RELEASES_REPOSITORY = 'iskorka-app/iskorka';

export type UpdateNotice =
  /** Check for Updates… is asking. */
  | { kind: 'checking' }
  /** A newer release to install with INSTALL_COMMAND (macOS). */
  | { kind: 'available'; version: string; url: string }
  /** Check for Updates… found a newer version, and it is downloading. */
  | { kind: 'downloading'; version: string }
  /** Downloaded: a restart installs it. */
  | { kind: 'ready'; version: string }
  /** Check for Updates… found nothing newer than this version. */
  | { kind: 'latest'; version: string }
  /** Check for Updates… could not reach the releases or read them. */
  | { kind: 'failed' };
