import { randomUUID } from 'node:crypto';
import { mkdirSync, rmSync } from 'node:fs';
import path from 'node:path';

import {
  DEFAULT_ENVIRONMENT,
  DRAFT_ID_PATTERN,
  GLEAM_ENVIRONMENTS,
  MAX_LOGPOINTS,
  MAX_PATH_LENGTH,
  MAX_RECENTLY_CLOSED,
  isCodeFile,
  isEnvironment,
  normalizeLogpoints,
} from '../shared/drafts.ts';
import { allowWriting, readCodeFile } from './code-files.ts';
import type { DraftsState, StoredDraft } from '../shared/drafts.ts';
import { OUTPUT_ORDERS } from '../shared/settings.ts';
import { readJsonOrSetAside, writeJsonAtomically } from './json-file.ts';

const STATE_FILE = 'drafts.json';
const WORKING_DIRECTORIES = 'drafts';
/** Guards against a runaway renderer filling the disk through the save channel. */
const MAX_CODE_LENGTH = 5_000_000;
const MAX_OPEN_DRAFTS = 200;

export class InvalidDraftsStateError extends Error {
  constructor(reason: string) {
    super(`invalid drafts state: ${reason}`);
    this.name = 'InvalidDraftsStateError';
  }
}

function isLogpointList(value: unknown): value is number[] {
  return Array.isArray(value) && value.length <= MAX_LOGPOINTS && value.every((line) => Number.isInteger(line) && line >= 1);
}

/** An absolute path; whether the folder still exists is checked when a host starts there. */
export function isFolderPath(value: unknown): value is string {
  return typeof value === 'string' && value.length <= MAX_PATH_LENGTH && path.isAbsolute(value);
}

function parseDraft(value: unknown): StoredDraft {
  if (typeof value !== 'object' || value === null) throw new InvalidDraftsStateError('draft is not an object');
  const { id, code, title, logpoints, workingDirectory, environment, outputOrder, file } = value as Record<string, unknown>;
  if (typeof id !== 'string' || !DRAFT_ID_PATTERN.test(id)) throw new InvalidDraftsStateError(`bad draft id ${String(id)}`);
  if (typeof code !== 'string' || code.length > MAX_CODE_LENGTH) throw new InvalidDraftsStateError(`bad code in draft ${id}`);
  if (title !== undefined && typeof title !== 'string') throw new InvalidDraftsStateError(`bad title in draft ${id}`);
  if (logpoints !== undefined && !isLogpointList(logpoints)) throw new InvalidDraftsStateError(`bad logpoints in draft ${id}`);
  if (workingDirectory !== undefined && !isFolderPath(workingDirectory)) throw new InvalidDraftsStateError(`bad working directory in draft ${id}`);
  if (file !== undefined && !(isFolderPath(file) && isCodeFile(file))) throw new InvalidDraftsStateError(`bad file in tab ${id}`);
  const draft: StoredDraft = { id, code };
  if (title) draft.title = title;
  if (logpoints && logpoints.length > 0) draft.logpoints = normalizeLogpoints(logpoints);
  if (workingDirectory) draft.workingDirectory = workingDirectory;
  if (file) draft.file = file;
  // The set of environments grows with engines: one this version does not know
  // opens the draft in the default instead of setting the whole file aside.
  if (environment !== undefined && !isEnvironment(environment)) console.warn(`draft ${id}: unknown environment ${String(environment)}, using ${DEFAULT_ENVIRONMENT}`);
  else if (environment !== undefined && environment !== DEFAULT_ENVIRONMENT) draft.environment = environment;
  // Same for an order of the output this version does not know: the tab follows the setting.
  const order = OUTPUT_ORDERS.find((candidate) => candidate === outputOrder);
  if (order) draft.outputOrder = order;
  else if (outputOrder !== undefined) console.warn(`draft ${id}: unknown output order ${String(outputOrder)}, following the setting`);
  return draft;
}

/** Validates state that crossed a process boundary (renderer IPC or the file on disk). */
export function parseDraftsState(value: unknown): DraftsState {
  if (typeof value !== 'object' || value === null) throw new InvalidDraftsStateError('state is not an object');
  const { open, activeId, closed, gleamEnvironment } = value as Record<string, unknown>;
  if (!Array.isArray(open) || !Array.isArray(closed)) throw new InvalidDraftsStateError('open and closed must be arrays');
  if (open.length > MAX_OPEN_DRAFTS) throw new InvalidDraftsStateError('too many open drafts');
  const parsedOpen = open.map(parseDraft);
  const parsedClosed = closed.slice(0, MAX_RECENTLY_CLOSED).map(parseDraft);
  const active = typeof activeId === 'string' && parsedOpen.some((draft) => draft.id === activeId) ? activeId : (parsedOpen[0]?.id ?? null);
  const state: DraftsState = { open: parsedOpen, activeId: active, closed: parsedClosed };
  // An unknown target is dropped, not the state: a `.gleam` file then opens on JavaScript.
  const gleam = GLEAM_ENVIRONMENTS.find((candidate) => candidate === gleamEnvironment);
  return gleam ? { ...state, gleamEnvironment: gleam } : state;
}

/**
 * A file tab gets its code from its file, and may be saved again. A file that
 * cannot be read any more leaves a draft named after it, without code.
 */
function withFileCode(draft: StoredDraft): StoredDraft {
  if (!draft.file) return draft;
  try {
    const code = readCodeFile(draft.file);
    allowWriting(draft.file);
    return { ...draft, code };
  } catch (error) {
    console.warn(`cannot read ${draft.file}; its tab becomes a draft`, error);
    const { file, ...rest } = draft;
    return { ...rest, title: rest.title ?? path.basename(file) };
  }
}

function freshState(): DraftsState {
  const draft = { id: randomUUID(), code: '' };
  return { open: [draft], activeId: draft.id, closed: [] };
}

// Keeps drafts.json and the per-draft working directories under one root
// (the app's userData). A working directory lives as long as its draft is
// open or still in the recently closed list. Only drafts this store itself saw
// leave the state get their directory removed: after a broken drafts.json the
// old drafts are unknown, and their folders (with whatever the code wrote
// there) are left alone instead of being swept as "forgotten".
export class DraftsStore {
  private readonly root: string;
  /** Draft ids of the last state loaded or saved; null before the first load. */
  private knownIds: Set<string> | null = null;

  constructor(root: string) {
    this.root = root;
  }

  private remember(state: DraftsState): DraftsState {
    this.knownIds = new Set([...state.open, ...state.closed].map((draft) => draft.id));
    return state;
  }

  private get statePath(): string {
    return path.join(this.root, STATE_FILE);
  }

  private get workingDirectoriesRoot(): string {
    return path.join(this.root, WORKING_DIRECTORIES);
  }

  load(): DraftsState {
    const stored = readJsonOrSetAside(this.statePath, parseDraftsState);
    if (!stored) return this.remember(freshState());
    const state = { ...stored, open: stored.open.map(withFileCode), closed: stored.closed.map(withFileCode) };
    return this.remember(state.open.length > 0 ? state : { ...freshState(), closed: state.closed });
  }

  save(state: DraftsState): void {
    // A file tab's code lives in its file.
    const withoutFileCode = (draft: StoredDraft): StoredDraft => (draft.file ? { ...draft, code: '' } : draft);
    writeJsonAtomically(this.statePath, { ...state, open: state.open.map(withoutFileCode), closed: state.closed.map(withoutFileCode) });
    const previouslyKnown = this.knownIds;
    this.remember(state);
    if (previouslyKnown) this.removeDroppedWorkingDirectories(previouslyKnown, state);
  }

  /** Where a draft's own working directory is, whether it exists or not. */
  ownFolderPath(draftId: string): string {
    if (!DRAFT_ID_PATTERN.test(draftId)) throw new InvalidDraftsStateError(`bad draft id ${draftId}`);
    return path.join(this.workingDirectoriesRoot, draftId);
  }

  /** Working directory of a draft, created on first use. */
  workingDirectory(draftId: string): string {
    if (!DRAFT_ID_PATTERN.test(draftId)) throw new InvalidDraftsStateError(`bad draft id ${draftId}`);
    const directory = path.join(this.workingDirectoriesRoot, draftId);
    mkdirSync(directory, { recursive: true });
    return directory;
  }

  // Removes the directories of drafts that were in the previous state and are
  // in neither list now; only draft-id names under our own drafts folder.
  private removeDroppedWorkingDirectories(previouslyKnown: Set<string>, state: DraftsState): void {
    const kept = new Set([...state.open, ...state.closed].map((draft) => draft.id));
    for (const id of previouslyKnown) {
      if (kept.has(id) || !DRAFT_ID_PATTERN.test(id)) continue;
      rmSync(path.join(this.workingDirectoriesRoot, id), { recursive: true, force: true });
    }
  }
}
