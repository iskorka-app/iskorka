import npa from 'npm-package-arg';

// Only packages from a registry go into the package store: a name with a
// version, a range or a tag. Directories, tarball URLs, git and aliases are
// refused: `file:` would link any local folder into the store, and git specs
// run git and the package's prepare script.

const REGISTRY_SPEC_TYPES = new Set(['version', 'range', 'tag']);

export class InvalidSpecError extends Error {
  readonly code = 'EINVALIDSPEC';
  readonly spec: string;

  constructor(spec: string, reason: string) {
    super(`${spec}: ${reason}`);
    this.name = 'InvalidSpecError';
    this.spec = spec;
  }
}

export interface InstallSpec {
  name: string;
  /** The spec as arborist takes it: `name` or `name@version-range-or-tag`. */
  spec: string;
  /** An exact version: saved as is, without the `^` npm adds. */
  exact: boolean;
}

function parse(raw: string): npa.Result {
  try {
    return npa(raw.trim());
  } catch (error) {
    throw new InvalidSpecError(raw, error instanceof Error ? error.message : String(error));
  }
}

export function parseInstallSpec(raw: string): InstallSpec {
  const parsed = parse(raw);
  if (!REGISTRY_SPEC_TYPES.has(parsed.type) || !parsed.name) {
    throw new InvalidSpecError(raw, 'only packages from the registry can be installed: a name, optionally with @version, @range or @tag');
  }
  return { name: parsed.name, spec: parsed.raw, exact: parsed.type === 'version' };
}

/** A bare package name, as removal takes it. */
export function parsePackageName(raw: string): string {
  const parsed = parse(raw);
  if (!parsed.name || parsed.name !== raw.trim() || !REGISTRY_SPEC_TYPES.has(parsed.type)) {
    throw new InvalidSpecError(raw, 'not a package name');
  }
  return parsed.name;
}
