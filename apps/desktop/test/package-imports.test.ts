import { describe, expect, it } from 'vitest';

import { scanPackageImports } from '../src/renderer/src/editor/package-imports.ts';

describe('scanPackageImports', () => {
  it('should find packages in imports, re-exports, dynamic imports and requires', () => {
    const code = [
      "import { chunk } from 'lodash-es/chunk'",
      "import 'side-effect'",
      "export * from '@scope/pkg'",
      "const day = require('dayjs')",
      "const later = await import(\"zod\")",
    ].join('\n');
    expect(scanPackageImports(code).map(({ packageName, line }) => [packageName, line])).toEqual([
      ['lodash-es', 1],
      ['side-effect', 2],
      ['@scope/pkg', 3],
      ['dayjs', 4],
      ['zod', 5],
    ]);
  });

  it('should skip relative paths, builtins and URLs', () => {
    const code = "import a from './local.ts'\nimport b from '../up'\nimport fs from 'node:fs'\nimport c from 'https://example.com/x.js'\nimport d from '/abs/x'";
    expect(scanPackageImports(code)).toEqual([]);
  });

  it('should give the columns of the quoted specifier, quotes included', () => {
    const [mention] = scanPackageImports("import x from 'abc'");
    // The opening quote is the 15th character; the closing one the 19th.
    expect(mention).toEqual({ packageName: 'abc', line: 1, startColumn: 15, endColumn: 20 });
  });

  const packagesIn = (...lines: string[]): string[] => scanPackageImports(lines.join('\n')).map(({ packageName }) => packageName);

  it('should skip imports in comments', () => {
    expect(packagesIn("// import { chunk } from 'lodash-es'", '/*', "import 'bob'", '*/', "import a from 'a' // from 'b'")).toEqual(['a']);
  });

  it('should skip text in strings and templates that reads like an import', () => {
    expect(packagesIn(`const note = "a note from 'bob'"`, `const other = 'say \\'hi\\' from "bob"'`, '`', "import x from 'bob'", '`')).toEqual([]);
  });

  it('should skip text of an element that reads like an import', () => {
    expect(packagesIn("const note = <p>a note from 'bob'</p>")).toEqual([]);
  });

  it('should find code after a string or a regular expression that holds comment and quote marks', () => {
    expect(packagesIn(`const s = "//"; const a = require('a')`, "const r = /[/*'`]/; const b = require('b')", "const half = 4 / 2; const c = require('c') / 1")).toEqual(['a', 'b', 'c']);
  });

  it('should find an import inside a template substitution', () => {
    expect(packagesIn("const s = `from 'x' ${`${{ a: 1 }.a}` + require('a')} from 'y'`", "import 'b'")).toEqual(['a', 'b']);
  });

  it('should find imports written over several lines, with comments inside', () => {
    const code = "import {\n  one, // from 'x'\n  two,\n} from 'abc'";
    expect(scanPackageImports(code)).toEqual([{ packageName: 'abc', line: 4, startColumn: 8, endColumn: 13 }]);
  });

  it('should keep the columns after a comment on the same line', () => {
    expect(scanPackageImports("/* from 'x' */ import 'abc'")).toEqual([{ packageName: 'abc', line: 1, startColumn: 23, endColumn: 28 }]);
  });

  it('should find imports in unfinished code', () => {
    expect(packagesIn("import { a, from 'a'", "const open = 'don", "const text = <p>don't</p>", "import b from 'b'", 'const x = (', "import {} from 'c'", 'const t = `')).toEqual(['a', 'b', 'c']);
  });

  it('should find imports in code with Windows line breaks', () => {
    expect(scanPackageImports("// from 'x'\r\nimport 'abc'\r\n")).toEqual([{ packageName: 'abc', line: 2, startColumn: 8, endColumn: 13 }]);
  });
});
