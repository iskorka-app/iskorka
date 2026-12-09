import { describe, expect, it } from 'vitest';

import { packageNameOf, typedPackageName, typesPackageName } from '../src/packages/package-names.ts';

describe('package names', () => {
  it.each([
    ['lodash-es', 'lodash-es'],
    ['lodash-es/chunk', 'lodash-es'],
    ['@scope/pkg', '@scope/pkg'],
    ['@scope/pkg/deep/file.js', '@scope/pkg'],
  ])('should take the package of %s', (specifier, name) => {
    expect(packageNameOf(specifier)).toBe(name);
  });

  it('should name the @types package of plain and scoped packages and back', () => {
    expect(typesPackageName('lodash-es')).toBe('@types/lodash-es');
    expect(typesPackageName('@sindresorhus/slugify')).toBe('@types/sindresorhus__slugify');
    expect(typedPackageName('@types/lodash-es')).toBe('lodash-es');
    expect(typedPackageName('@types/sindresorhus__slugify')).toBe('@sindresorhus/slugify');
    expect(typedPackageName('lodash-es')).toBeUndefined();
  });
});
