// Prettier: the renderer formats in a worker of its own; main
// finds the Prettier config file that Prettier itself would use for the code
// and reads it as data.

/** Renderer → main: Prettier options for code named `fileName` in `folder` (null: the draft's own folder). */
export const PRETTIER_CONFIG_CHANNEL = 'format:prettier-config';

export type PrettierOptionValue = string | number | boolean;
export type PrettierOptions = Readonly<Record<string, PrettierOptionValue>>;

/**
 * What the code's config file says. `none`: there is none, and the app's
 * Formatting settings apply. `unreadable`: there is one, but its options are
 * not known, so the code is not formatted rather than formatted otherwise.
 */
export type PrettierConfig =
  | { kind: 'none' }
  /** Plugins the file lists are not loaded: the app formats without them. */
  | { kind: 'file'; file: string; options: PrettierOptions }
  | { kind: 'unreadable'; file: string; reason: string };
