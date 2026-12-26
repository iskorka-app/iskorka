import type { Language } from '../../../shared/drafts.ts';
import type { PrettierOptions } from '../../../shared/formatting.ts';
import type { Settings } from '../../../shared/settings.ts';
import PrettierWorker from './prettier.worker.ts?worker';

// Formatting with Prettier, done by prettier.worker.ts.

/** Prettier formats the JS engine's languages; Gleam has its own formatter (main runs it), Elixir none here. */
export type FormattedLanguage = Exclude<Language, 'elixir' | 'gleam'>;

export interface FormatRequest {
  id: number;
  code: string;
  language: FormattedLanguage;
  options: PrettierOptions;
}

export type FormatResult = { ok: true; code: string } | { ok: false; error: string };
export type FormatResponse = { id: number } & FormatResult;

/** The Formatting settings as Prettier's options, for code without a config file of its own. */
export function prettierOptionsOf(settings: Settings): PrettierOptions {
  return {
    printWidth: settings.formatPrintWidth,
    tabWidth: settings.formatTabWidth,
    useTabs: settings.formatUseTabs,
    semi: settings.formatSemicolons,
    singleQuote: settings.formatSingleQuote,
    trailingComma: settings.formatTrailingCommas,
    bracketSpacing: settings.formatBracketSpacing,
    arrowParens: settings.formatArrowParens,
  };
}

/** Line endings stay as the code has them, unless a config file says otherwise. */
const BASE_OPTIONS: PrettierOptions = { endOfLine: 'auto' };

let worker: Worker | null = null;
let nextId = 1;
const pending = new Map<number, (result: FormatResult) => void>();

/** Starts with the first format: no part of Prettier loads until the user formats. */
function prettierWorker(): Worker {
  if (worker) return worker;
  const started = new PrettierWorker();
  started.onmessage = ({ data: { id, ...result } }: MessageEvent<FormatResponse>) => {
    pending.get(id)?.(result);
    pending.delete(id);
  };
  // A worker that failed to load answers nothing: its formats fail, and the next one starts another.
  started.onerror = (event) => {
    for (const settle of pending.values()) settle({ ok: false, error: event.message || 'Prettier did not start' });
    pending.clear();
    started.terminate();
    if (worker === started) worker = null;
  };
  worker = started;
  return started;
}

export function formatWithPrettier(code: string, language: FormattedLanguage, options: PrettierOptions): Promise<FormatResult> {
  const id = nextId;
  nextId += 1;
  return new Promise((resolve) => {
    pending.set(id, resolve);
    prettierWorker().postMessage({ id, code, language, options: { ...BASE_OPTIONS, ...options } } satisfies FormatRequest);
  });
}
