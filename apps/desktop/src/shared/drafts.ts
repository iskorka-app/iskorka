// Tabs as stored on disk and exchanged between main and renderer. A draft is
// a tab the app keeps with its code; a file tab is bound to a file, and the
// app keeps only its path: the code lives in the file. Both share this record,
// the file tab marked by `file`.

import type { OutputOrder } from './settings.ts';

export const DRAFTS_LOAD_CHANNEL = 'drafts:load';
export const DRAFTS_SAVE_CHANNEL = 'drafts:save';
/** Synchronous save for the page's last moments; see IskorkaApi.saveDraftsNow. */
export const DRAFTS_SAVE_NOW_CHANNEL = 'drafts:save-now';

/** Recently closed drafts that Cmd+Shift+T can bring back. */
export const MAX_RECENTLY_CLOSED = 10;

/**
 * Where a draft's code runs. The JS engine offers Node and the two with a
 * page; the BEAM engine offers the BEAM, where Elixir runs; Gleam runs
 * compiled to JavaScript or to Erlang on the BEAM.
 */
export const ENVIRONMENTS = ['node', 'browser', 'browser-node', 'beam', 'gleam-js', 'gleam-beam'] as const;
export type Environment = (typeof ENVIRONMENTS)[number];
export const DEFAULT_ENVIRONMENT: Environment = 'node';

/**
 * Where a draft runs, as the picker's button and a tab's tooltip name it. A
 * language with one place goes by the language: Elixir, not BEAM.
 */
export const ENVIRONMENT_LABELS: Readonly<Record<Environment, string>> = {
  node: 'Node',
  browser: 'Browser',
  'browser-node': 'Browser + Node',
  beam: 'Elixir',
  'gleam-js': 'Gleam · JavaScript',
  'gleam-beam': 'Gleam · BEAM',
};

export interface EnvironmentOption {
  environment: Environment;
  /** The name under the group's language. */
  label: string;
  /** What sets it apart from its neighbours, each claim one the app shows. */
  description: string;
}

export type Engine = 'js' | 'beam' | 'gleam';

/** The environments of each engine, as the picker groups them by language. */
export const ENVIRONMENT_GROUPS: ReadonlyArray<{ label: string; engine: Engine; options: readonly EnvironmentOption[] }> = [
  {
    label: 'JavaScript / TypeScript',
    engine: 'js',
    options: [
      { environment: 'node', label: 'Node', description: "Node's API, no page" },
      { environment: 'browser', label: 'Browser', description: 'A page under the output, no Node API' },
      { environment: 'browser-node', label: 'Browser + Node', description: "A page under the output, with Node's API" },
    ],
  },
  { label: 'Elixir', engine: 'beam', options: [{ environment: 'beam', label: 'BEAM', description: 'A VM per tab. Needs Elixir installed' }] },
  // The JavaScript target needs nothing installed; its Int is a JS number. The BEAM
  // target runs in the Elixir tabs' runner: bignums, and processes of gleam_erlang.
  {
    label: 'Gleam',
    engine: 'gleam',
    options: [
      { environment: 'gleam-js', label: 'JavaScript', description: 'Starts at once. Int is exact up to 2⁵³' },
      { environment: 'gleam-beam', label: 'BEAM', description: 'Needs Elixir installed. Int of any size, processes' },
    ],
  },
];

/** The Gleam targets; a `.gleam` file opens on the one chosen last. */
export const GLEAM_ENVIRONMENTS = ['gleam-js', 'gleam-beam'] as const satisfies readonly Environment[];
export type GleamEnvironment = (typeof GLEAM_ENVIRONMENTS)[number];

export const isGleamEnvironment = (environment: Environment): environment is GleamEnvironment => GLEAM_ENVIRONMENTS.some((gleam) => gleam === environment);

/** The environments that run in a BEAM VM: Elixir's, and Gleam's on the BEAM. */
export const runsOnBeam = (environment: Environment): boolean => environment === 'beam' || environment === 'gleam-beam';

/** The environments of the JS engine: TypeScript, its checks and the loop guard belong to them only. */
export const isJsEnvironment = (environment: Environment): boolean =>
  environment === 'node' || environment === 'browser' || environment === 'browser-node';

export const isEnvironment = (value: unknown): value is Environment => ENVIRONMENTS.some((environment) => environment === value);

/** The environments whose code runs in a page shown under the output; not Node, not the BEAM. */
export const runsInPage = (environment: Environment): boolean => environment === 'browser' || environment === 'browser-node';

export interface StoredDraft {
  id: string;
  code: string;
  /** Set when the user renamed the draft; otherwise the title comes from the first line. */
  title?: string;
  /** 1-based lines with a logpoint, ascending; absent when there are none. */
  logpoints?: number[];
  /** A folder the user chose to run the draft in (absolute); absent for the draft's own folder. */
  workingDirectory?: string;
  /** Absent for the default, Node. */
  environment?: Environment;
  /** The tab's own order of the output; absent while the tab follows the setting. */
  outputOrder?: OutputOrder;
  /** A file tab's file (absolute). Its code is read from the file, not stored with the tab. */
  file?: string;
}

/** Extensions of the JS engine's languages: TypeScript and JavaScript, JSX in both. */
export const TYPESCRIPT_EXTENSIONS = ['.ts', '.tsx', '.mts', '.cts'] as const;
export const JAVASCRIPT_EXTENSIONS = ['.js', '.jsx', '.mjs', '.cjs'] as const;
/** Elixir scripts and modules; both run as a script. */
export const ELIXIR_EXTENSIONS = ['.exs', '.ex'] as const;
/** Gleam scripts and modules: a file with its own `pub fn main` runs as a module. */
export const GLEAM_EXTENSIONS = ['.gleam'] as const;
export const CODE_FILE_EXTENSIONS: readonly string[] = [...TYPESCRIPT_EXTENSIONS, ...JAVASCRIPT_EXTENSIONS, ...ELIXIR_EXTENSIONS, ...GLEAM_EXTENSIONS];

export type Language = 'typescript' | 'javascript' | 'elixir' | 'gleam';

const extensionOf = (file: string): string => /\.[^./\\]+$/.exec(file)?.[0]?.toLowerCase() ?? '';

/** Whether a file is one an engine runs: by its extension. */
export const isCodeFile = (file: string): boolean => CODE_FILE_EXTENSIONS.includes(extensionOf(file));

const isElixirFile = (file: string): boolean => (ELIXIR_EXTENSIONS as readonly string[]).includes(extensionOf(file));
/** A Gleam file; a tab opening one runs on the Gleam target chosen last. */
export const isGleamFile = (file: string): boolean => (GLEAM_EXTENSIONS as readonly string[]).includes(extensionOf(file));

/**
 * A file tab's language comes from its extension. A draft's from where it
 * runs: Elixir on the BEAM, Gleam on a Gleam target, else TypeScript (the
 * default for new tabs).
 */
export function languageOf(draft: StoredDraft): Language {
  if (draft.file) {
    if (isElixirFile(draft.file)) return 'elixir';
    if (isGleamFile(draft.file)) return 'gleam';
    return (JAVASCRIPT_EXTENSIONS as readonly string[]).includes(extensionOf(draft.file)) ? 'javascript' : 'typescript';
  }
  if (draft.environment === 'beam') return 'elixir';
  return draft.environment && isGleamEnvironment(draft.environment) ? 'gleam' : 'typescript';
}

/** The last part of a path, on any OS. */
export const fileNameOf = (file: string): string => file.split(/[\\/]/).filter(Boolean).at(-1) ?? file;

/** The folder of a file, on any OS; a root keeps its separator (`/`, `C:\\`). */
export function folderOf(file: string): string {
  const cut = Math.max(file.lastIndexOf('/'), file.lastIndexOf('\\'));
  if (cut < 0) return file;
  const isRoot = cut === 0 || (cut === 2 && file[1] === ':');
  return file.slice(0, isRoot ? cut + 1 : cut);
}

// A closing tag, a self-closing tag or an import of react (as in the editor's typings loader).
const MENTIONS_JSX = /<\/|\/>|from\s+['"]react/;

/** What Save As offers for a draft: its title and `.exs` for Elixir, `.gleam` for Gleam; `.tsx` when the code has JSX, `.ts` otherwise. */
export function suggestedFileName(draft: StoredDraft): string {
  const base = (draft.title ?? 'untitled').replace(/[\\/:*?"<>|]+/g, '-').trim() || 'untitled';
  if (languageOf(draft) === 'elixir') return `${base}.exs`;
  if (languageOf(draft) === 'gleam') return `${base}.gleam`;
  return `${base}${MENTIONS_JSX.test(draft.code) ? '.tsx' : '.ts'}`;
}

/** The environments a tab can switch to: a file tab stays with its language's engine, a draft goes anywhere. */
export function environmentsFor(draft: StoredDraft): readonly Environment[] {
  if (!draft.file) return ENVIRONMENTS;
  const language = languageOf(draft);
  const engine: Engine = language === 'elixir' ? 'beam' : language === 'gleam' ? 'gleam' : 'js';
  return ENVIRONMENT_GROUPS.filter((group) => group.engine === engine).flatMap((group) => group.options.map((option) => option.environment));
}

/** Where a tab runs: a file of a language runs on its engine whatever was stored with it. */
export function environmentOf(draft: StoredDraft): Environment {
  const stored = draft.environment ?? DEFAULT_ENVIRONMENT;
  const allowed = environmentsFor(draft);
  return allowed.includes(stored) ? stored : (allowed[0] ?? DEFAULT_ENVIRONMENT);
}

/** The order a tab shows its output in: its own, or the setting's until it has one. */
export const outputOrderOf = (draft: StoredDraft, defaultOrder: OutputOrder): OutputOrder => draft.outputOrder ?? defaultOrder;

/** The tab in the other order than it shows now. Back at the setting's order, it follows the setting again. */
export function withOutputOrderToggled(draft: StoredDraft, defaultOrder: OutputOrder): StoredDraft {
  const toggled: OutputOrder = outputOrderOf(draft, defaultOrder) === 'chronological' ? 'by-line' : 'chronological';
  const { outputOrder: _previous, ...rest } = draft;
  return toggled === defaultOrder ? rest : { ...rest, outputOrder: toggled };
}

export interface DraftsState {
  open: StoredDraft[];
  activeId: string | null;
  /** Most recently closed first. */
  closed: StoredDraft[];
  /** The Gleam target a tab was last switched to, where a `.gleam` file opens; JavaScript until then. */
  gleamEnvironment?: GleamEnvironment;
}

/** Longer than any real path; guards the save channel. */
export const MAX_PATH_LENGTH = 4096;

/** Guards the save channel; nobody sets this many logpoints by hand. */
export const MAX_LOGPOINTS = 1000;

/** Ascending unique positive lines: two logpoints merge when the line between them is deleted. */
export function normalizeLogpoints(lines: Iterable<number>): number[] {
  return [...new Set(lines)].filter((line) => Number.isInteger(line) && line >= 1).sort((a, b) => a - b);
}

/** Draft ids name working directories, so they are restricted to a safe alphabet. */
export const DRAFT_ID_PATTERN = /^[a-z0-9-]{1,64}$/;
export const isDraftId = (value: unknown): value is string => typeof value === 'string' && DRAFT_ID_PATTERN.test(value);

const TITLE_MAX_LENGTH = 30;
export const UNTITLED = 'Untitled';

/** First non-empty line, trimmed and shortened, unless the user renamed the draft. */
export function draftTitle(draft: StoredDraft): string {
  if (draft.file) return fileNameOf(draft.file);
  if (draft.title) return draft.title;
  const firstLine = draft.code.split('\n').find((line) => line.trim().length > 0)?.trim();
  if (!firstLine) return UNTITLED;
  return firstLine.length > TITLE_MAX_LENGTH ? `${firstLine.slice(0, TITLE_MAX_LENGTH - 1)}…` : firstLine;
}

/** The open draft `step` places from the active one in the order of the tabs, around the ends; null when there is none to go to. */
export function neighbourDraftId({ open, activeId }: Pick<DraftsState, 'open' | 'activeId'>, step: 1 | -1): string | null {
  const index = open.findIndex((draft) => draft.id === activeId);
  if (index === -1) return null;
  return open[(index + step + open.length) % open.length]?.id ?? null;
}
