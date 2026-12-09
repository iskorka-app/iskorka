// Errors of the main process. Electron would show them in a native dialog
// over everything; main logs them instead and the window shows a quiet line
// along its bottom (main/main-errors.ts). The renderer shows and dismisses it.

/** Renderer → main: the error to show now, or null. */
export const MAIN_ERROR_NOTICE_CHANNEL = 'main-errors:notice';
/** Main → renderer: the error to show changed (payload: MainErrorNotice or null). */
export const MAIN_ERROR_NOTICE_CHANGED_CHANNEL = 'main-errors:notice-changed';
/** Renderer → main: hide the line; the same error stays hidden if it repeats, a new one shows. */
export const MAIN_ERROR_DISMISS_CHANNEL = 'main-errors:dismiss';

export interface MainErrorNotice {
  /** The first line of the error's message. */
  message: string;
  /** For Copy details: version, platform, time, stack and where the log is. */
  details: string;
  /** How many times this error has happened in a row. */
  count: number;
}
