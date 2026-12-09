// Names of npm packages, without any dependency: the run worker uses them too.

/** The package a bare specifier asks for, without its subpath: `pkg` or `@scope/pkg`. */
export function packageNameOf(specifier: string): string {
  const parts = specifier.split('/');
  return (specifier.startsWith('@') ? parts.slice(0, 2) : parts.slice(0, 1)).join('/');
}

/** DefinitelyTyped's name for a package's typings: `x` → `@types/x`, `@scope/x` → `@types/scope__x`. */
export function typesPackageName(name: string): string {
  return name.startsWith('@') ? `@types/${name.slice(1).replace('/', '__')}` : `@types/${name}`;
}

/** The package an `@types/…` package types: `@types/x` → `x`, `@types/scope__x` → `@scope/x`; undefined for others. */
export function typedPackageName(name: string): string | undefined {
  if (!name.startsWith('@types/')) return undefined;
  const typed = name.slice('@types/'.length);
  return typed.includes('__') ? `@${typed.replace('__', '/')}` : typed;
}
