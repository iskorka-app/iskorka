import { packageNameOf } from '@iskorka/engine-js/package-names';

import { maskNonCode } from './code-mask.ts';

// Where a draft names npm packages, found without parsing: the editor's
// package typings and missing-package markers need only the name and spot.
// The patterns run over code without its comments and string contents.

/** Group 1 is the specifier with its quotes. */
const IMPORT_PATTERNS = [
  // `from` only after an import's or an export's names: JSX text may hold the word too.
  /\b(?:import|export)\b[\p{ID_Continue}$\s,{}*'"]*?\bfrom\s*((['"])[^'"\n]+\2)/dgu,
  /\bimport\s*((['"])[^'"\n]+\2)/dgu,
  /\bimport\s*\(\s*((['"])[^'"\n]+\2)\s*\)/dgu,
  /\brequire\s*\(\s*((['"])[^'"\n]+\2)\s*\)/dgu,
];
/** Relative and absolute paths, `node:` builtins and URLs name no package. */
const NOT_A_PACKAGE = /^(?:\.|\/|[a-z][a-z0-9+.-]*:)/i;

export interface PackageMention {
  packageName: string;
  line: number;
  /** The quoted specifier, quotes included, in Monaco's columns: 1-based, end exclusive. */
  startColumn: number;
  endColumn: number;
}

/** Packages the code imports or requires by a string, where it names them. */
export function scanPackageImports(code: string): PackageMention[] {
  const masked = maskNonCode(code);
  const specifiers = IMPORT_PATTERNS.flatMap((pattern) => [...masked.matchAll(pattern)].map((match) => match.indices?.[1] ?? [0, 0]));
  specifiers.sort(([a], [b]) => a - b);

  const mentions: PackageMention[] = [];
  let line = 1;
  let lineStart = 0;
  for (const [start, end] of specifiers) {
    for (let next = code.indexOf('\n', lineStart); next !== -1 && next < start; next = code.indexOf('\n', lineStart)) {
      line += 1;
      lineStart = next + 1;
    }
    const specifier = code.slice(start + 1, end - 1);
    if (NOT_A_PACKAGE.test(specifier)) continue;
    mentions.push({ packageName: packageNameOf(specifier), line, startColumn: start - lineStart + 1, endColumn: end - lineStart + 1 });
  }
  return mentions;
}
