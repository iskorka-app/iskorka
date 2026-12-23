import { appendFileSync, mkdirSync, renameSync, statSync } from 'node:fs';
import path from 'node:path';

import type { MainErrorNotice } from '../shared/main-errors.ts';

// Errors of the main process, without Electron: main/main-errors.ts hands in
// where the log goes and wires the notice to the windows. Nothing here may
// throw: it runs inside the process's last-resort error handlers.

/** main.log moves to main.1.log past this size; one older log is kept. */
export const MAX_LOG_BYTES = 1024 * 1024;
const LOG_FILE = 'main.log';
const OLD_LOG_FILE = 'main.1.log';
/** A message longer than this is cut in the line; the details keep all of it. */
const MAX_MESSAGE_LENGTH = 200;

export interface MainErrorReportOptions {
  /** Asked at each report: the profile folder can change while the app starts. */
  logFolder: () => string;
  version: string;
  /** `${process.platform}-${process.arch}`. */
  platform: string;
  /** Shown as ~ in the log and the details, which a user may paste into an issue. */
  home: string;
  now?: () => Date;
  maxLogBytes?: number;
}

/** Text of whatever was thrown or rejected; a value whose toString throws still gets one. */
/** Causes followed past the error itself; a chain can loop. */
const MAX_CAUSES = 5;

/** An error's stack, and the stacks of the errors it was caused by. */
function stackOf(error: Error, depth = 0): string {
  const stack = error.stack ?? `${error.name}: ${error.message}`;
  return error.cause instanceof Error && depth < MAX_CAUSES ? `${stack}\nCaused by: ${stackOf(error.cause, depth + 1)}` : stack;
}

function describe(error: unknown): { message: string; text: string } {
  if (error instanceof Error) return { message: error.message, text: stackOf(error) };
  try {
    const text = String(error);
    return { message: text, text };
  } catch {
    return { message: '[object with no text]', text: '[object with no text]' };
  }
}

function firstLine(text: string): string {
  const line = text.split('\n', 1)[0] ?? '';
  return line.length > MAX_MESSAGE_LENGTH ? `${line.slice(0, MAX_MESSAGE_LENGTH)}…` : line;
}

/** The same error again: same source, message and innermost frame. */
function errorKey(source: string, text: string): string {
  const lines = text.split('\n');
  const frame = lines.find((line) => line.trimStart().startsWith('at ')) ?? '';
  return `${source}\n${lines[0] ?? ''}\n${frame.trim()}`;
}

export class MainErrorReport {
  readonly #options: Required<MainErrorReportOptions>;
  #notice: MainErrorNotice | null = null;
  #key: string | null = null;
  #dismissedKey: string | null = null;
  readonly #listeners = new Set<(notice: MainErrorNotice | null) => void>();

  constructor(options: MainErrorReportOptions) {
    this.#options = { now: () => new Date(), maxLogBytes: MAX_LOG_BYTES, ...options };
  }

  /** Only logs the error: for one the user sees where it belongs, as in its tab. Never throws. */
  log(error: unknown, source: string): void {
    this.#record(error, source);
  }

  /** Logs the error and shows it, unless the user dismissed this same error. Never throws. */
  report(error: unknown, source: string): void {
    const { version, platform } = this.#options;
    const { message, text, stack, time, logFile } = this.#record(error, source);
    const key = errorKey(source, text);
    if (key === this.#dismissedKey) return;
    const count = key === this.#key && this.#notice ? this.#notice.count + 1 : 1;
    const details = [`Iskorka ${version} on ${platform}`, `${time}, ${source}`, stack, this.#logLine(logFile)].join('\n');
    this.#key = key;
    this.#set({ message: firstLine(message), details, count });
  }

  notice(): MainErrorNotice | null {
    return this.#notice;
  }

  dismiss(): void {
    if (!this.#notice) return;
    this.#dismissedKey = this.#key;
    this.#key = null;
    this.#set(null);
  }

  onChange(listener: (notice: MainErrorNotice | null) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  #record(error: unknown, source: string) {
    const { message, text } = describe(error);
    const { version, platform } = this.#options;
    const time = this.#options.now().toISOString();
    const stack = this.#hideHome(text);
    const logFile = this.#append(`${time} ${source} Iskorka ${version} ${platform}\n${stack}\n\n`);
    return { message, text, stack, time, logFile };
  }

  #set(notice: MainErrorNotice | null): void {
    this.#notice = notice;
    for (const listener of this.#listeners) {
      try {
        listener(notice);
      } catch (error) {
        console.error('a main error listener failed', error);
      }
    }
  }

  /** Where the log is, for the details: or that this error did not get there. */
  #logLine({ file, written }: { file: string | null; written: boolean }): string {
    if (!file) return 'Log: not written';
    return written ? `Log: ${this.#hideHome(file)}` : `Log: not written to ${this.#hideHome(file)}`;
  }

  #hideHome(text: string): string {
    const { home } = this.#options;
    if (!home) return text;
    // A file:// URL in a Windows stack spells the home folder with forward slashes.
    return text.replaceAll(home, '~').replaceAll(home.replaceAll('\\', '/'), '~');
  }

  /** Appends to main.log: which file, if its folder could be named, and whether the entry got there. */
  #append(entry: string): { file: string | null; written: boolean } {
    let file: string | null = null;
    try {
      file = path.join(this.#options.logFolder(), LOG_FILE);
      mkdirSync(path.dirname(file), { recursive: true });
      const size = statSync(file, { throwIfNoEntry: false })?.size ?? 0;
      if (size > 0 && size + Buffer.byteLength(entry) > this.#options.maxLogBytes) renameSync(file, path.join(path.dirname(file), OLD_LOG_FILE));
      appendFileSync(file, entry);
      return { file, written: true };
    } catch (error) {
      console.error(`cannot write ${file ?? 'the log'}`, error);
      return { file, written: false };
    }
  }
}
