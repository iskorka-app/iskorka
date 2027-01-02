import { useEffect, useRef, useState } from 'react';
import type { KeyboardEvent } from 'react';

import type { MenuCommand } from '../../../shared/ipc.ts';
import {
  COMMANDS,
  chordOf,
  chordOfKeyPress,
  commandOfChord,
  defaultChordOf,
  displayChord,
  fixedShortcut,
  needsModifier,
  secondChordOf,
  withChord,
  withChordTaken,
} from '../../../shared/keybindings.ts';
import type { CommandInfo } from '../../../shared/keybindings.ts';

import {
  ARROW_PARENS,
  CODE_FONTS,
  FONT_SIZE_RANGE,
  LOOP_GUARD_ITERATIONS_RANGE,
  LOOP_GUARD_MODES,
  LOOP_GUARD_TIME_MS_RANGE,
  OUTPUT_MODES,
  OUTPUT_ORDERS,
  PRINT_WIDTH_RANGE,
  TAB_WIDTH_RANGE,
  TRAILING_COMMAS,
  isIntegerWithin,
} from '../../../shared/settings.ts';
import type { ArrowParens, CodeFont, IntegerRange, LoopGuardMode, OutputMode, OutputOrder, Settings, TrailingCommas } from '../../../shared/settings.ts';
import { ENVIRONMENTS } from '../../../shared/drafts.ts';
import type { AppInfo } from '../../../shared/ipc.ts';
import { SYSTEM_THEME, THEMES } from '../../../shared/themes.ts';
import type { ThemeKind } from '../../../shared/themes.ts';
import { EnvironmentPicker } from '../drafts/EnvironmentPicker.tsx';
import { AboutSection } from './AboutSection.tsx';
import { ElixirSection } from './ElixirSection.tsx';
import { EnvironmentSection } from './EnvironmentSection.tsx';

const OUTPUT_MODE_LABELS: Record<OutputMode, string> = {
  panel: 'Output pane',
  inline: 'Inline in the editor',
  both: 'Both',
};

const OUTPUT_ORDER_LABELS: Record<OutputOrder, string> = {
  'by-line': 'By line',
  chronological: 'Chronological',
};

const CODE_FONT_LABELS: Record<CodeFont, string> = {
  'jetbrains-mono': 'JetBrains Mono',
  system: 'System monospace',
};

const FONT_SIZES = Array.from({ length: FONT_SIZE_RANGE.max - FONT_SIZE_RANGE.min + 1 }, (_, index) => FONT_SIZE_RANGE.min + index);

const LOOP_GUARD_MODE_LABELS: Record<LoopGuardMode, string> = {
  time: 'After a time limit',
  iterations: 'After an iteration limit',
  both: 'After either limit',
  off: 'Never (Stop only)',
};

const TRAILING_COMMA_LABELS: Record<TrailingCommas, string> = {
  all: 'Wherever allowed',
  es5: 'Where ES5 allows them',
  none: 'None',
};

const ARROW_PARENS_LABELS: Record<ArrowParens, string> = {
  always: 'Always: (x) => x',
  avoid: 'When needed: x => x',
};

interface LimitInputProps {
  label: string;
  value: number;
  range: IntegerRange;
  disabled: boolean;
  testId: string;
  onCommit: (value: number) => void;
}

const formatLimit = (value: number): string => value.toLocaleString('en-US');

/** A number field that saves only values within its range and marks the rest invalid. */
function LimitInput({ label, value, range, disabled, testId, onCommit }: LimitInputProps) {
  const [text, setText] = useState(String(value));
  useEffect(() => setText(String(value)), [value]);
  const parse = (input: string): number | null => {
    const number = Number(input);
    return input.trim() !== '' && isIntegerWithin(range, number) ? number : null;
  };
  return (
    <label className="settings-cells">
      {label}
      <input
        type="number"
        min={range.min}
        max={range.max}
        step={1}
        value={text}
        disabled={disabled}
        aria-invalid={parse(text) === null}
        data-testid={testId}
        onChange={(event) => {
          setText(event.target.value);
          const number = parse(event.target.value);
          if (number !== null) onCommit(number);
        }}
      />
      <span className="settings-hint">
        {formatLimit(range.min)}–{formatLimit(range.max)}
      </span>
    </label>
  );
}

const THEME_GROUPS: ReadonlyArray<[ThemeKind, string]> = [
  ['dark', 'Dark'],
  ['light', 'Light'],
];

function ThemeOptions({ kinds }: { kinds: readonly ThemeKind[] }) {
  return THEME_GROUPS.filter(([kind]) => kinds.includes(kind)).map(([kind, label]) => (
    <optgroup key={kind} label={label}>
      {THEMES.filter((theme) => theme.kind === kind).map((theme) => (
        <option key={theme.id} value={theme.id}>
          {theme.name}
        </option>
      ))}
    </optgroup>
  ));
}

interface SectionProps {
  settings: Settings;
  onChange: (change: Partial<Settings>) => void;
}

interface CheckboxProps {
  label: string;
  checked: boolean;
  testId: string;
  onChange: (checked: boolean) => void;
}

function Checkbox({ label, checked, testId, onChange }: CheckboxProps) {
  return (
    <label className="settings-row">
      <input type="checkbox" checked={checked} data-testid={testId} onChange={(event) => onChange(event.target.checked)} />
      {label}
    </label>
  );
}

// Where the snippets are: the app's data, or a folder the user picks.
function SnippetsFolder({ settings, onChange }: SectionProps) {
  const choose = () => {
    window.iskorka.chooseFolder().then(
      (folder) => {
        if (folder) onChange({ snippetsFolder: folder });
      },
      (error: unknown) => console.error('cannot choose a folder', error),
    );
  };
  return (
    <fieldset>
      <legend>Snippets</legend>
      <span className="settings-folder" title={settings.snippetsFolder ?? undefined} data-testid="snippets-folder">
        {settings.snippetsFolder ?? "In the app's data (default)"}
      </span>
      <div className="settings-row">
        <button type="button" data-testid="snippets-folder-choose" onClick={choose}>
          Choose Folder…
        </button>
        {settings.snippetsFolder ? (
          <button type="button" data-testid="snippets-folder-reset" onClick={() => onChange({ snippetsFolder: null })}>
            Use the Default
          </button>
        ) : null}
      </div>
      <span className="settings-hint">
        One Markdown file per snippet. A folder in git, iCloud Drive or Dropbox shares them between machines, and changes made there show up here. Snippets of the
        folder used before stay in it.
      </span>
    </fieldset>
  );
}

function GeneralSection({ settings, onChange }: SectionProps) {
  return (
    <>
      <fieldset>
        <legend>Output</legend>
        {OUTPUT_MODES.map((mode) => (
          <label key={mode} className="settings-row">
            <input
              type="radio"
              name="output-mode"
              checked={settings.outputMode === mode}
              data-testid={`output-mode-${mode}`}
              onChange={() => onChange({ outputMode: mode })}
            />
            {OUTPUT_MODE_LABELS[mode]}
          </label>
        ))}
        <div className="settings-row" role="radiogroup" aria-label="Default order in the pane">
          Default order in the pane:
          {OUTPUT_ORDERS.map((order) => (
            <label key={order} className="settings-row">
              <input
                type="radio"
                name="output-order"
                checked={settings.outputOrder === order}
                data-testid={`output-order-${order}`}
                onChange={() => onChange({ outputOrder: order })}
              />
              {OUTPUT_ORDER_LABELS[order]}
            </label>
          ))}
        </div>
        <Checkbox label="Show undefined" checked={settings.showUndefined} testId="show-undefined" onChange={(showUndefined) => onChange({ showUndefined })} />
        <Checkbox
          label="Dim the previous run's output"
          checked={settings.dimStaleOutput}
          testId="dim-stale-output"
          onChange={(dimStaleOutput) => onChange({ dimStaleOutput })}
        />
        <Checkbox
          label="Hatch the previous run's output"
          checked={settings.hatchStaleOutput}
          testId="hatch-stale-output"
          onChange={(hatchStaleOutput) => onChange({ hatchStaleOutput })}
        />
        <Checkbox
          label="Fold long values after 10 lines"
          checked={settings.foldLongValues}
          testId="fold-long-values"
          onChange={(foldLongValues) => onChange({ foldLongValues })}
        />
      </fieldset>
      <SnippetsFolder settings={settings} onChange={onChange} />
      <fieldset>
        <legend>Updates</legend>
        <Checkbox
          label="Check for updates automatically"
          checked={settings.checkForUpdates}
          testId="check-for-updates"
          onChange={(checkForUpdates) => onChange({ checkForUpdates })}
        />
        <span className="settings-hint">
          Asks GitHub for the latest release when the app starts and every 6 hours. Off, the app makes no such request; Check for Updates… in the menu still asks.
        </span>
      </fieldset>
    </>
  );
}

function AppearanceSection({ settings, onChange }: SectionProps) {
  return (
    <>
      <fieldset className="settings-grid">
        <legend>Theme and font</legend>
        <label className="settings-cells">
          Theme
          <select value={settings.theme} data-testid="theme" onChange={(event) => onChange({ theme: event.target.value })}>
            <option value={SYSTEM_THEME}>As in the system</option>
            <ThemeOptions kinds={['dark', 'light']} />
          </select>
        </label>
        {settings.theme === SYSTEM_THEME ? (
          <>
            <label className="settings-cells">
              Light
              <select value={settings.lightTheme} data-testid="light-theme" onChange={(event) => onChange({ lightTheme: event.target.value })}>
                <ThemeOptions kinds={['light', 'dark']} />
              </select>
            </label>
            <label className="settings-cells">
              Dark
              <select value={settings.darkTheme} data-testid="dark-theme" onChange={(event) => onChange({ darkTheme: event.target.value })}>
                <ThemeOptions kinds={['dark', 'light']} />
              </select>
            </label>
          </>
        ) : null}
        <label className="settings-cells">
          Font
          <select
            value={settings.codeFont}
            data-testid="code-font"
            onChange={(event) => {
              const codeFont = CODE_FONTS.find((font) => font === event.target.value);
              if (codeFont) onChange({ codeFont });
            }}
          >
            {CODE_FONTS.map((font) => (
              <option key={font} value={font}>
                {CODE_FONT_LABELS[font]}
              </option>
            ))}
          </select>
        </label>
        <label className="settings-cells">
          Size
          <select value={settings.fontSize} data-testid="font-size" onChange={(event) => onChange({ fontSize: Number(event.target.value) })}>
            {FONT_SIZES.map((size) => (
              <option key={size} value={size}>
                {size}
              </option>
            ))}
          </select>
        </label>
      </fieldset>
      <fieldset>
        <legend>Editor and output</legend>
        <Checkbox label="Ligatures" checked={settings.fontLigatures} testId="font-ligatures" onChange={(fontLigatures) => onChange({ fontLigatures })} />
        <Checkbox label="Line numbers" checked={settings.lineNumbers} testId="line-numbers" onChange={(lineNumbers) => onChange({ lineNumbers })} />
        <Checkbox label="Wrap long lines" checked={settings.wordWrap} testId="word-wrap" onChange={(wordWrap) => onChange({ wordWrap })} />
        <Checkbox
          label="Highlight the line with the cursor"
          checked={settings.highlightActiveLine}
          testId="highlight-active-line"
          onChange={(highlightActiveLine) => onChange({ highlightActiveLine })}
        />
        <Checkbox
          label="Colour brackets by depth"
          checked={settings.bracketColours}
          testId="bracket-colours"
          onChange={(bracketColours) => onChange({ bracketColours })}
        />
        <Checkbox
          label="Colour values in the output with the theme"
          checked={settings.outputHighlight}
          testId="output-highlight"
          onChange={(outputHighlight) => onChange({ outputHighlight })}
        />
      </fieldset>
    </>
  );
}

function RunSection({ settings, onChange }: SectionProps) {
  const { loopGuardMode } = settings;
  return (
    <>
      <fieldset className="settings-grid">
        <legend>New drafts</legend>
        {/* Not a <label>: a click on an option in it would also press the picker's button. */}
        <div className="settings-cells">
          <span aria-hidden>Run in</span>
          <EnvironmentPicker
            environment={settings.newDraftEnvironment}
            environments={ENVIRONMENTS}
            onChange={(environment) => onChange({ newDraftEnvironment: environment })}
            label="Run new drafts in"
            testId="new-draft-environment"
            className="settings-picker"
          />
        </div>
      </fieldset>
      <fieldset className="settings-grid">
        <legend>Loop guard</legend>
        <label className="settings-cells">
          Stop a synchronous loop
          <select
            value={loopGuardMode}
            data-testid="loop-guard-mode"
            onChange={(event) => {
              const mode = LOOP_GUARD_MODES.find((option) => option === event.target.value);
              if (mode) onChange({ loopGuardMode: mode });
            }}
          >
            {LOOP_GUARD_MODES.map((mode) => (
              <option key={mode} value={mode}>
                {LOOP_GUARD_MODE_LABELS[mode]}
              </option>
            ))}
          </select>
        </label>
        <LimitInput
          label="Time limit, ms"
          value={settings.loopGuardTimeMs}
          range={LOOP_GUARD_TIME_MS_RANGE}
          disabled={loopGuardMode !== 'time' && loopGuardMode !== 'both'}
          testId="loop-guard-time"
          onCommit={(value) => onChange({ loopGuardTimeMs: value })}
        />
        <LimitInput
          label="Iteration limit"
          value={settings.loopGuardIterations}
          range={LOOP_GUARD_ITERATIONS_RANGE}
          disabled={loopGuardMode !== 'iterations' && loopGuardMode !== 'both'}
          testId="loop-guard-iterations"
          onCommit={(value) => onChange({ loopGuardIterations: value })}
        />
        <span className="settings-hint" data-testid="loop-guard-scope">
          JavaScript and TypeScript tabs only. An Elixir tab has no loop guard: its processes are preempted and never freeze the app, and Stop ends a run.
        </span>
      </fieldset>
    </>
  );
}

// The options are Prettier's and apply to code without a Prettier config file
// of its own, as in Prettier itself; gleam format has none.
function FormattingSection({ settings, onChange }: SectionProps) {
  return (
    <>
      <fieldset>
        <legend>Format</legend>
        <Checkbox label="Format on save" checked={settings.formatOnSave} testId="format-on-save" onChange={(formatOnSave) => onChange({ formatOnSave })} />
        <span className="settings-hint">Edit → Format Document formats the code at any time: JavaScript and TypeScript with Prettier, Gleam with gleam format.</span>
      </fieldset>
      <fieldset className="settings-grid">
        <legend>Prettier options</legend>
        <LimitInput
          label="Line width"
          value={settings.formatPrintWidth}
          range={PRINT_WIDTH_RANGE}
          disabled={false}
          testId="format-print-width"
          onCommit={(formatPrintWidth) => onChange({ formatPrintWidth })}
        />
        <LimitInput
          label="Indent width"
          value={settings.formatTabWidth}
          range={TAB_WIDTH_RANGE}
          disabled={false}
          testId="format-tab-width"
          onCommit={(formatTabWidth) => onChange({ formatTabWidth })}
        />
        <label className="settings-cells">
          Trailing commas
          <select
            value={settings.formatTrailingCommas}
            data-testid="format-trailing-commas"
            onChange={(event) => {
              const formatTrailingCommas = TRAILING_COMMAS.find((option) => option === event.target.value);
              if (formatTrailingCommas) onChange({ formatTrailingCommas });
            }}
          >
            {TRAILING_COMMAS.map((option) => (
              <option key={option} value={option}>
                {TRAILING_COMMA_LABELS[option]}
              </option>
            ))}
          </select>
        </label>
        <label className="settings-cells">
          Arrow parameters in parentheses
          <select
            value={settings.formatArrowParens}
            data-testid="format-arrow-parens"
            onChange={(event) => {
              const formatArrowParens = ARROW_PARENS.find((option) => option === event.target.value);
              if (formatArrowParens) onChange({ formatArrowParens });
            }}
          >
            {ARROW_PARENS.map((option) => (
              <option key={option} value={option}>
                {ARROW_PARENS_LABELS[option]}
              </option>
            ))}
          </select>
        </label>
      </fieldset>
      <fieldset>
        <Checkbox label="Semicolons" checked={settings.formatSemicolons} testId="format-semicolons" onChange={(formatSemicolons) => onChange({ formatSemicolons })} />
        <Checkbox label="Single quotes" checked={settings.formatSingleQuote} testId="format-single-quote" onChange={(formatSingleQuote) => onChange({ formatSingleQuote })} />
        <Checkbox
          label="Spaces inside braces: { a }"
          checked={settings.formatBracketSpacing}
          testId="format-bracket-spacing"
          onChange={(formatBracketSpacing) => onChange({ formatBracketSpacing })}
        />
        <Checkbox label="Indent with tabs" checked={settings.formatUseTabs} testId="format-use-tabs" onChange={(formatUseTabs) => onChange({ formatUseTabs })} />
        <span className="settings-hint">
          A Prettier config file next to the code or in a folder above it replaces these options: .prettierrc (JSON or YAML), .prettierrc.json, .json5,
          .yaml, .toml, or "prettier" in package.json. Configs that are code, such as prettier.config.js, are not run, and Prettier plugins are not loaded.
        </span>
      </fieldset>
    </>
  );
}

/** What the row of a command says under its shortcut: a chord another command has, or one that cannot be used. */
type ShortcutNotice = { kind: 'taken'; command: MenuCommand; chord: string; owner: CommandInfo } | { kind: 'refused'; command: MenuCommand; text: string };

// Keyboard shortcuts. A click on a shortcut records the next
// chord; while it records, the menu runs nothing (main/menu.ts). A chord
// another command has goes to this one only when the user takes it, and the
// other command is left without one: two commands never share a chord.
function KeybindingsSection({ settings, onChange }: SectionProps) {
  const { platform } = window.iskorka;
  const { keybindings } = settings;
  const [recording, setRecording] = useState<MenuCommand | null>(null);
  const [notice, setNotice] = useState<ShortcutNotice | null>(null);
  useEffect(() => {
    if (recording === null) return undefined;
    window.iskorka.setRecordingShortcut(true);
    return () => window.iskorka.setRecordingShortcut(false);
  }, [recording]);
  const shown = (chord: string): string => displayChord(chord, platform);

  const assign = (command: MenuCommand, chord: string) => {
    setRecording(null);
    const owner = commandOfChord(chord, keybindings, platform);
    if (owner && owner.id !== command) {
      setNotice({ kind: 'taken', command, chord, owner });
      return;
    }
    setNotice(null);
    onChange({ keybindings: withChord(keybindings, command, chord, platform) });
  };
  const take = (command: MenuCommand, chord: string) => {
    setNotice(null);
    onChange({ keybindings: withChordTaken(keybindings, command, chord, platform) });
  };
  const record = (command: MenuCommand) => (event: KeyboardEvent<HTMLButtonElement>) => {
    if (recording !== command) return;
    // The keys are the chord, not commands for the dialog (Esc would close it).
    event.preventDefault();
    event.stopPropagation();
    const plain = !event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey;
    if (plain && event.code === 'Escape') {
      setRecording(null);
      return;
    }
    if (plain && (event.code === 'Backspace' || event.code === 'Delete')) {
      assign(command, '');
      return;
    }
    const chord = chordOfKeyPress(event, platform);
    // A modifier alone: the key is still to come.
    if (!chord) return;
    const fixed = fixedShortcut(chord, platform);
    const modifiers = platform === 'darwin' ? '⌘, ⌃ or ⌥' : 'Ctrl or Alt';
    if (fixed) setNotice({ kind: 'refused', command, text: `${shown(chord)} is ${fixed}. Press another one.` });
    else if (needsModifier(chord)) setNotice({ kind: 'refused', command, text: `${shown(chord)} would type in the editor. Add ${modifiers}.` });
    else assign(command, chord);
  };

  return (
    <>
      <fieldset className="shortcuts">
        <legend>Keyboard shortcuts</legend>
        {COMMANDS.map(({ id, label }) => (
          <div key={id} className="shortcut-row" data-testid={`shortcut-row-${id}`}>
            <span>
              {label}
              {secondChordOf(id, keybindings, platform) ? (
                <span className="shortcut-second" data-testid={`shortcut-second-${id}`}>
                  also {shown(secondChordOf(id, keybindings, platform))}
                </span>
              ) : null}
            </span>
            <button
              type="button"
              className={recording === id ? 'shortcut shortcut-recording' : 'shortcut'}
              data-testid={`shortcut-${id}`}
              onClick={() => {
                setNotice(null);
                setRecording(id);
              }}
              onKeyDown={record(id)}
              // Space would click the button on its way up.
              onKeyUp={(event) => recording === id && event.preventDefault()}
              onBlur={() => setRecording((current) => (current === id ? null : current))}
            >
              {recording === id ? 'Press keys…' : shown(chordOf(id, keybindings, platform)) || '—'}
            </button>
            {Object.hasOwn(keybindings, id) ? (
              <button type="button" data-testid={`shortcut-reset-${id}`} onClick={() => assign(id, defaultChordOf(id, platform))}>
                Reset
              </button>
            ) : (
              <span />
            )}
            {notice?.command === id && notice.kind === 'taken' ? (
              <span className="shortcut-notice" role="alert" data-testid="shortcut-taken">
                {shown(notice.chord)} is the shortcut of {notice.owner.label}.
                <button type="button" data-testid="shortcut-take" onClick={() => take(id, notice.chord)}>
                  Take It
                </button>
                <button type="button" data-testid="shortcut-keep" onClick={() => setNotice(null)}>
                  Cancel
                </button>
              </span>
            ) : null}
            {notice?.command === id && notice.kind === 'refused' ? (
              <span className="shortcut-notice" role="alert" data-testid="shortcut-refused">
                {notice.text}
              </span>
            ) : null}
          </div>
        ))}
      </fieldset>
      <div className="settings-row">
        <button
          type="button"
          disabled={Object.keys(keybindings).length === 0}
          data-testid="shortcuts-reset-all"
          onClick={() => {
            setNotice(null);
            setRecording(null);
            onChange({ keybindings: {} });
          }}
        >
          Reset All
        </button>
        <span className="settings-hint">Click a shortcut and press the new keys. Backspace leaves the command without one, Esc keeps it as it was.</span>
      </div>
    </>
  );
}

const SECTIONS = [
  { id: 'general', label: 'General' },
  { id: 'appearance', label: 'Appearance' },
  { id: 'run', label: 'Run' },
  { id: 'formatting', label: 'Formatting' },
  { id: 'keys', label: 'Keyboard Shortcuts' },
  { id: 'elixir', label: 'Elixir' },
  { id: 'environment', label: 'Environment variables' },
  { id: 'about', label: 'About' },
] as const;
type SectionId = (typeof SECTIONS)[number]['id'];

/** Each new count opens the dialog (if it is closed), on `section` if it names one, else where it was. */
export interface SettingsRequest {
  count: number;
  section: SectionId | null;
}

interface SettingsDialogProps {
  request: SettingsRequest;
  appInfo: AppInfo | null;
  settings: Settings;
  onChange: (change: Partial<Settings>) => void;
  /** The dialog opened or closed: a Browser draft's page must not cover it. */
  onOpenChange: (open: boolean) => void;
}

// A modal <dialog> inside the main window rather than a second window: it
// gets Esc and a focus trap from the platform and needs no extra preload or
// IPC trust. Sections on the left; the dialog remembers the
// last one while the app runs.
export function SettingsDialog({ request, settings, appInfo, onChange, onOpenChange }: SettingsDialogProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [open, setOpen] = useState(false);
  useEffect(() => onOpenChange(open), [open, onOpenChange]);
  const [section, setSection] = useState<SectionId>('general');

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog || request.count === 0) return;
    if (request.section) setSection(request.section);
    if (!dialog.open) {
      dialog.showModal();
      setOpen(true);
    }
  }, [request]);

  // Up and down move between sections, like in a vertical tab list.
  const onNavKeyDown = (event: KeyboardEvent<HTMLElement>): void => {
    const step = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0;
    if (step === 0) return;
    event.preventDefault();
    const index = SECTIONS.findIndex(({ id }) => id === section);
    const next = SECTIONS[(index + step + SECTIONS.length) % SECTIONS.length];
    if (!next) return;
    setSection(next.id);
    event.currentTarget.querySelector<HTMLButtonElement>(`[data-section="${next.id}"]`)?.focus();
  };

  return (
    <dialog ref={dialogRef} className="settings" data-testid="settings" aria-labelledby="settings-title" onClose={() => setOpen(false)}>
      <h2 id="settings-title">Settings</h2>
      <div className="settings-body">
        <nav className="settings-nav" role="tablist" aria-orientation="vertical" aria-label="Settings sections" onKeyDown={onNavKeyDown}>
          {SECTIONS.map(({ id, label }) => (
            <button
              key={id}
              type="button"
              role="tab"
              id={`settings-tab-${id}`}
              aria-selected={section === id}
              aria-controls="settings-page"
              tabIndex={section === id ? 0 : -1}
              data-section={id}
              data-testid={`settings-section-${id}`}
              onClick={() => setSection(id)}
            >
              {label}
            </button>
          ))}
        </nav>
        <div className="settings-page" id="settings-page" role="tabpanel" aria-labelledby={`settings-tab-${section}`}>
          {section === 'general' ? <GeneralSection settings={settings} onChange={onChange} /> : null}
          {section === 'appearance' ? <AppearanceSection settings={settings} onChange={onChange} /> : null}
          {section === 'run' ? <RunSection settings={settings} onChange={onChange} /> : null}
          {section === 'formatting' ? <FormattingSection settings={settings} onChange={onChange} /> : null}
          {section === 'keys' ? <KeybindingsSection settings={settings} onChange={onChange} /> : null}
          {section === 'elixir' ? <ElixirSection settings={settings} onChange={onChange} /> : null}
          {section === 'environment' ? <EnvironmentSection open={open} /> : null}
          {section === 'about' ? <AboutSection appInfo={appInfo} /> : null}
        </div>
      </div>
      <div className="settings-actions">
        <span className="settings-hint" data-testid="app-versions">
          {appInfo ? `Electron ${appInfo.electron} · Node ${appInfo.node}` : ''}
        </span>
        <button type="button" data-testid="settings-done" onClick={() => dialogRef.current?.close()}>
          Done
        </button>
      </div>
    </dialog>
  );
}
