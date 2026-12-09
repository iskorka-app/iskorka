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
});
