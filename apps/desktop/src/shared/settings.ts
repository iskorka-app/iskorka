// App settings as stored in userData/settings.json and exchanged between main
// and renderer. The file stays flat: sections of the settings window are only
// a way to show it. It keeps only what differs from the defaults
// (main/settings-store.ts), so missing keys, new ones included, take their
// defaults. Environment variables are kept apart: they are encrypted with
// safeStorage and never written here.

import { DEFAULT_ENVIRONMENT } from './drafts.ts';
import type { Environment } from './drafts.ts';
import type { Keybindings } from './keybindings.ts';
import { DEFAULT_DARK_THEME, DEFAULT_LIGHT_THEME, SYSTEM_THEME } from './themes.ts';

export const SETTINGS_LOAD_CHANNEL = 'settings:load';
export const SETTINGS_SAVE_CHANNEL = 'settings:save';

export const OUTPUT_MODES = ['panel', 'inline', 'both'] as const;
export type OutputMode = (typeof OUTPUT_MODES)[number];

export const OUTPUT_ORDERS = ['by-line', 'chronological'] as const;
export type OutputOrder = (typeof OUTPUT_ORDERS)[number];

/** The font of the editor and the output: the bundled JetBrains Mono, or the system's monospace font. */
export const CODE_FONTS = ['jetbrains-mono', 'system'] as const;
export type CodeFont = (typeof CODE_FONTS)[number];

export const LOOP_GUARD_MODES = ['time', 'iterations', 'both', 'off'] as const;
export type LoopGuardMode = (typeof LOOP_GUARD_MODES)[number];

/** Prettier's trailingComma and arrowParens values. */
export const TRAILING_COMMAS = ['all', 'es5', 'none'] as const;
export type TrailingCommas = (typeof TRAILING_COMMAS)[number];
export const ARROW_PARENS = ['always', 'avoid'] as const;
export type ArrowParens = (typeof ARROW_PARENS)[number];

export interface Settings {
  /** A theme id, or `system` to follow the OS with lightTheme and darkTheme (shared/themes.ts). */
  theme: string;
  lightTheme: string;
  darkTheme: string;
  /** Where values appear: the output pane, inline after the code, or both. */
  outputMode: OutputMode;
  /** The pane shows entries opposite their lines, or in the order they appeared with line numbers. */
  outputOrder: OutputOrder;
  /** Show `undefined` produced by auto-log; hidden by default. */
  showUndefined: boolean;
  /** Colour values in the output with the theme's syntax colours. */
  outputHighlight: boolean;
  /** Dim the previous run's output while it is on screen (stale entries). */
  dimStaleOutput: boolean;
  /** Hatch the previous run's output while it is on screen (stale entries). */
  hatchStaleOutput: boolean;
  /** With wrapping, a value longer than 10 lines in the chronological output is folded until opened. */
  foldLongValues: boolean;
  codeFont: CodeFont;
  /** In pixels, for the editor and the output alike. */
  fontSize: number;
  fontLigatures: boolean;
  lineNumbers: boolean;
  /** Highlight the line the cursor is on. */
  highlightActiveLine: boolean;
  /** Colour each pair of brackets by how deep it is nested. */
  bracketColours: boolean;
  /** Long lines of code and long values in the output wrap instead of running past the edge. */
  wordWrap: boolean;
  /** Which limit stops a loop that runs synchronously for too long; `off` leaves only Stop. */
  loopGuardMode: LoopGuardMode;
  loopGuardTimeMs: number;
  loopGuardIterations: number;
  /** Width of the output pane as a share of the window, set with the splitter. */
  outputShare: number;
  /** Where a new draft runs; each draft can change its own. */
  newDraftEnvironment: Environment;
  /** Browser drafts show their page under the output. */
  showWebView: boolean;
  /** Height of the web view as a share of the output pane, set with its splitter. */
  webViewShare: number;
  /** The code is formatted before each save: JS by Prettier, Gleam by gleam format. */
  formatOnSave: boolean;
  // Prettier's options for code without a Prettier config file of its own;
  // a config file found from the working folder upward replaces them all.
  formatPrintWidth: number;
  formatTabWidth: number;
  formatUseTabs: boolean;
  formatSemicolons: boolean;
  formatSingleQuote: boolean;
  formatTrailingCommas: TrailingCommas;
  /** Spaces inside object braces: `{ a }` rather than `{a}`. */
  formatBracketSpacing: boolean;
  formatArrowParens: ArrowParens;
  /** Where the snippets are: any folder, such as a git repository or a synced one; null for the app's data. */
  snippetsFolder: string | null;
  /** Shortcuts the user changed (shared/keybindings.ts); the rest keep their defaults. */
  keybindings: Keybindings;
  /** The folder with `elixir`; null: found where people install it. */
  elixirPath: string | null;
  /** Ask GitHub for the latest release at launch and every 6 hours; off, the app asks only from Check for Updates…. */
  checkForUpdates: boolean;
}

export interface IntegerRange {
  min: number;
  max: number;
}

export const LOOP_GUARD_TIME_MS_RANGE: IntegerRange = { min: 100, max: 60_000 };
export const LOOP_GUARD_ITERATIONS_RANGE: IntegerRange = { min: 1000, max: 1_000_000_000 };
export const OUTPUT_SHARE_RANGE = { min: 0.15, max: 0.85 } as const;
export const FONT_SIZE_RANGE: IntegerRange = { min: 10, max: 24 };
export const DEFAULT_OUTPUT_SHARE = 0.4;
export const WEB_VIEW_SHARE_RANGE = { min: 0.15, max: 0.85 } as const;
export const DEFAULT_WEB_VIEW_SHARE = 0.5;
export const PRINT_WIDTH_RANGE: IntegerRange = { min: 40, max: 200 };
export const TAB_WIDTH_RANGE: IntegerRange = { min: 1, max: 8 };

export const DEFAULT_SETTINGS: Readonly<Settings> = {
  theme: SYSTEM_THEME,
  lightTheme: DEFAULT_LIGHT_THEME,
  darkTheme: DEFAULT_DARK_THEME,
  outputMode: 'panel',
  outputOrder: 'by-line',
  showUndefined: false,
  outputHighlight: true,
  dimStaleOutput: true,
  hatchStaleOutput: true,
  foldLongValues: false,
  codeFont: 'jetbrains-mono',
  fontSize: 14,
  fontLigatures: true,
  lineNumbers: false,
  highlightActiveLine: true,
  bracketColours: true,
  wordWrap: true,
  loopGuardMode: 'time',
  loopGuardTimeMs: 1000,
  loopGuardIterations: 10_000_000,
  outputShare: DEFAULT_OUTPUT_SHARE,
  newDraftEnvironment: DEFAULT_ENVIRONMENT,
  showWebView: true,
  webViewShare: DEFAULT_WEB_VIEW_SHARE,
  formatOnSave: false,
  // Prettier's own defaults.
  formatPrintWidth: 80,
  formatTabWidth: 2,
  formatUseTabs: false,
  formatSemicolons: true,
  formatSingleQuote: false,
  formatTrailingCommas: 'all',
  formatBracketSpacing: true,
  formatArrowParens: 'always',
  snippetsFolder: null,
  keybindings: {},
  elixirPath: null,
  checkForUpdates: true,
};

export function isIntegerWithin(range: IntegerRange, value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= range.min && value <= range.max;
}
