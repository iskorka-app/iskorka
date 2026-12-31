import path from 'node:path';

import {
  ARROW_PARENS,
  CODE_FONTS,
  DEFAULT_SETTINGS,
  FONT_SIZE_RANGE,
  LOOP_GUARD_ITERATIONS_RANGE,
  LOOP_GUARD_MODES,
  LOOP_GUARD_TIME_MS_RANGE,
  OUTPUT_MODES,
  OUTPUT_ORDERS,
  OUTPUT_SHARE_RANGE,
  PRINT_WIDTH_RANGE,
  TAB_WIDTH_RANGE,
  TRAILING_COMMAS,
  WEB_VIEW_SHARE_RANGE,
  isIntegerWithin,
} from '../shared/settings.ts';
import { MAX_PATH_LENGTH, isEnvironment } from '../shared/drafts.ts';
import type { Settings } from '../shared/settings.ts';
import { keybindingsFrom } from '../shared/keybindings.ts';
import type { Keybindings } from '../shared/keybindings.ts';
import { SYSTEM_THEME, THEME_IDS } from '../shared/themes.ts';
import { readJsonOrSetAside, writeJsonAtomically } from './json-file.ts';

const SETTINGS_FILE = 'settings.json';

/**
 * The file keeps only the settings that differ from their defaults, so a
 * changed default reaches everyone who has not chosen otherwise. `version: 2`
 * marks such a file. A file without it was saved before 2026-11-24 with every
 * key, so a value there may be the default of its time rather than a choice.
 */
const FILE_VERSION = 2;

/** Defaults changed since files kept every key. Line numbers were on until 2026-11-24. */
const DEFAULTS_BEFORE_VERSION_2: Partial<Settings> = { lineNumbers: true };

export class InvalidSettingsError extends Error {
  constructor(reason: string) {
    super(`invalid settings: ${reason}`);
    this.name = 'InvalidSettingsError';
  }
}

const isOneOf =
  <T extends string>(options: readonly T[]) =>
  (value: unknown): value is T =>
    options.some((option) => option === value);

const isThemeId = isOneOf(THEME_IDS);
const isAbsolutePathOrNull = (value: unknown): value is string | null =>
  value === null || (typeof value === 'string' && value.length <= MAX_PATH_LENGTH && path.isAbsolute(value));
const isBoolean = (value: unknown): value is boolean => typeof value === 'boolean';

const VALIDATORS: { [Key in keyof Settings]: (value: unknown) => value is Settings[Key] } = {
  theme: (value): value is string => value === SYSTEM_THEME || isThemeId(value),
  lightTheme: isThemeId,
  darkTheme: isThemeId,
  outputMode: isOneOf(OUTPUT_MODES),
  outputOrder: isOneOf(OUTPUT_ORDERS),
  showUndefined: isBoolean,
  outputHighlight: isBoolean,
  dimStaleOutput: isBoolean,
  hatchStaleOutput: isBoolean,
  foldLongValues: isBoolean,
  codeFont: isOneOf(CODE_FONTS),
  fontSize: (value): value is number => isIntegerWithin(FONT_SIZE_RANGE, value),
  fontLigatures: isBoolean,
  lineNumbers: isBoolean,
  wordWrap: isBoolean,
  highlightActiveLine: isBoolean,
  bracketColours: isBoolean,
  loopGuardMode: isOneOf(LOOP_GUARD_MODES),
  loopGuardTimeMs: (value): value is number => isIntegerWithin(LOOP_GUARD_TIME_MS_RANGE, value),
  loopGuardIterations: (value): value is number => isIntegerWithin(LOOP_GUARD_ITERATIONS_RANGE, value),
  outputShare: (value): value is number =>
    typeof value === 'number' && Number.isFinite(value) && value >= OUTPUT_SHARE_RANGE.min && value <= OUTPUT_SHARE_RANGE.max,
  newDraftEnvironment: isEnvironment,
  showWebView: isBoolean,
  webViewShare: (value): value is number =>
    typeof value === 'number' && Number.isFinite(value) && value >= WEB_VIEW_SHARE_RANGE.min && value <= WEB_VIEW_SHARE_RANGE.max,
  formatOnSave: isBoolean,
  formatPrintWidth: (value): value is number => isIntegerWithin(PRINT_WIDTH_RANGE, value),
  formatTabWidth: (value): value is number => isIntegerWithin(TAB_WIDTH_RANGE, value),
  formatUseTabs: isBoolean,
  formatSemicolons: isBoolean,
  formatSingleQuote: isBoolean,
  formatTrailingCommas: isOneOf(TRAILING_COMMAS),
  formatBracketSpacing: isBoolean,
  formatArrowParens: isOneOf(ARROW_PARENS),
  // Any object: keybindingsFrom then keeps what this version knows, so a shortcut does not cost the other settings.
  keybindings: (value): value is Keybindings => typeof value === 'object' && value !== null && !Array.isArray(value),
  snippetsFolder: (value): value is string | null => isAbsolutePathOrNull(value),
  elixirPath: (value): value is string | null => isAbsolutePathOrNull(value),
  checkForUpdates: isBoolean,
};

function assignValidated<Key extends keyof Settings>(settings: Settings, key: Key, value: unknown): void {
  const isValid = VALIDATORS[key];
  if (!isValid(value)) throw new InvalidSettingsError(`bad value for ${key}`);
  settings[key] = value;
}

/**
 * Validates settings that crossed a process boundary (renderer IPC or the file
 * on disk). A missing key takes its default, so a file written before a setting
 * existed stays valid; a key with a wrong value makes the whole value invalid.
 * Unknown keys are dropped.
 */
export function parseSettings(value: unknown): Settings {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new InvalidSettingsError('settings is not an object');
  const settings: Settings = { ...DEFAULT_SETTINGS };
  for (const key of Object.keys(VALIDATORS) as Array<keyof Settings>) {
    if (Object.hasOwn(value, key)) assignValidated(settings, key, (value as Record<string, unknown>)[key]);
  }
  settings.keybindings = keybindingsFrom(settings.keybindings);
  return settings;
}

/** In a file that kept every key, an old default is not a choice: the current default replaces it. */
function dropOldDefaults(file: unknown): unknown {
  if (typeof file !== 'object' || file === null || Array.isArray(file) || Object.hasOwn(file, 'version')) return file;
  const choices: Record<string, unknown> = { ...file };
  for (const [key, oldDefault] of Object.entries(DEFAULTS_BEFORE_VERSION_2)) {
    if (choices[key] === oldDefault) delete choices[key];
  }
  return choices;
}

// Keeps settings.json under the app's userData, next to drafts.json.
export class SettingsStore {
  private readonly file: string;
  private readonly listeners = new Set<(settings: Settings) => void>();

  constructor(root: string) {
    this.file = path.join(root, SETTINGS_FILE);
  }

  load(): Settings {
    // parseSettings drops `version` with the other unknown keys.
    return readJsonOrSetAside(this.file, (file) => parseSettings(dropOldDefaults(file))) ?? { ...DEFAULT_SETTINGS };
  }

  save(settings: Settings): void {
    // By value: keybindings is an object, and an empty one is the default.
    const changed = Object.entries(settings).filter(([key, value]) => JSON.stringify(value) !== JSON.stringify(DEFAULT_SETTINGS[key as keyof Settings]));
    writeJsonAtomically(this.file, { version: FILE_VERSION, ...Object.fromEntries(changed) });
    for (const listener of this.listeners) listener(settings);
  }

  /** Settings main acts on itself (the snippets folder) follow each save. */
  onSave(listener: (settings: Settings) => void): void {
    this.listeners.add(listener);
  }
}
