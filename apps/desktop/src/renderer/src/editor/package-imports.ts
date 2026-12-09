import { packageNameOf } from '@iskorka/engine-js/package-names';

// Where a draft names npm packages, found without parsing: the editor's
// package typings and missing-package markers need only the name and spot.

const IMPORT_PATTERNS = [
  /\bfrom\s*(['"])([^'"\n]+)\1/g,
  /\bimport\s*(['"])([^'"\n]+)\1/g,
  /\bimport\s*\(\s*(['"])([^'"\n]+)\1\s*\)/g,
  /\brequire\s*\(\s*(['"])([^'"\n]+)\1\s*\)/g,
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
  const mentions: PackageMention[] = [];
  code.split('\n').forEach((text, index) => {
    for (const pattern of IMPORT_PATTERNS) {
      for (const match of text.matchAll(pattern)) {
        const specifier = match[2] ?? '';
        if (NOT_A_PACKAGE.test(specifier)) continue;
        const quote = (match.index ?? 0) + match[0].indexOf(`${match[1] ?? ''}${specifier}`);
        mentions.push({ packageName: packageNameOf(specifier), line: index + 1, startColumn: quote + 1, endColumn: quote + specifier.length + 3 });
      }
    }
  });
  return mentions;
}
