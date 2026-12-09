import { transformSync } from 'oxc-transform';
import type { SourceMap } from 'oxc-transform';

type SourceLang = 'ts' | 'tsx' | 'jsx' | 'js';

const LANG_BY_EXTENSION: ReadonlyArray<[RegExp, SourceLang]> = [
  [/\.tsx$/, 'tsx'],
  [/\.(?:ts|mts|cts)$/, 'ts'],
  [/\.jsx$/, 'jsx'],
];

export interface CompiledModule {
  code: string;
  map: SourceMap;
}

export class TranspileError extends Error {
  constructor(filename: string, messages: string[]) {
    super(`cannot transpile ${filename}: ${messages.join('; ')}`);
    this.name = 'TranspileError';
  }
}

export function langFor(filename: string): SourceLang {
  return LANG_BY_EXTENSION.find(([pattern]) => pattern.test(filename))?.[1] ?? 'js';
}

function transform(filename: string, source: string, sourcemap: boolean) {
  const result = transformSync(filename, source, {
    lang: langFor(filename),
    sourceType: 'module',
    jsx: { runtime: 'automatic' },
    sourcemap,
  });
  if (result.errors.length > 0) {
    throw new TranspileError(filename, result.errors.map((error) => error.message));
  }
  return result;
}

// Strips types and compiles JSX to the automatic runtime, keeping ESM syntax.
export function transpileToModule(filename: string, source: string): string {
  return transform(filename, source, false).code;
}

export function compileModule(filename: string, source: string): CompiledModule {
  const result = transform(filename, source, true);
  if (!result.map) throw new TranspileError(filename, ['oxc-transform returned no source map']);
  return { code: result.code, map: result.map };
}
