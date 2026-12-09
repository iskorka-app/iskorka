import { describe, expect, it } from 'vitest';

import { InvalidSpecError, parseInstallSpec, parsePackageName } from '../src/packages/install-specs.ts';

describe('parseInstallSpec', () => {
  it.each([
    ['lodash-es', { name: 'lodash-es', spec: 'lodash-es', exact: false }],
    ['dayjs@1', { name: 'dayjs', spec: 'dayjs@1', exact: false }],
    ['dayjs@^1.11.0', { name: 'dayjs', spec: 'dayjs@^1.11.0', exact: false }],
    ['dayjs@latest', { name: 'dayjs', spec: 'dayjs@latest', exact: false }],
    ['dayjs@1.11.0', { name: 'dayjs', spec: 'dayjs@1.11.0', exact: true }],
    ['@sindresorhus/slugify@2', { name: '@sindresorhus/slugify', spec: '@sindresorhus/slugify@2', exact: false }],
    ['  lodash  ', { name: 'lodash', spec: 'lodash', exact: false }],
  ])('should take the registry spec %s', (raw, expected) => {
    expect(parseInstallSpec(raw)).toEqual(expected);
  });

  it.each([
    ['a local folder', 'file:../secrets'],
    ['a relative path', '../x'],
    ['a git repository', 'git+https://github.com/a/b.git'],
    ['a GitHub shorthand', 'user/repo'],
    ['a tarball URL', 'https://example.com/x.tgz'],
    ['an alias', 'x@npm:lodash@4'],
    ['a name with spaces', 'Bad Name'],
  ])('should refuse %s', (_kind, raw) => {
    expect(() => parseInstallSpec(raw)).toThrow(InvalidSpecError);
  });
});

describe('parsePackageName', () => {
  it('should take plain and scoped names', () => {
    expect(parsePackageName('lodash-es')).toBe('lodash-es');
    expect(parsePackageName('@scope/pkg')).toBe('@scope/pkg');
  });

  it.each(['lodash@4', '../x', 'file:x', ''])('should refuse %j', (raw) => {
    expect(() => parsePackageName(raw)).toThrow(InvalidSpecError);
  });
});
