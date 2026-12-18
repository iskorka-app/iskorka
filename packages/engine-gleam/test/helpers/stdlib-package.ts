import { cpSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { vendorPaths } from '../../src/vendor.ts';

/**
 * The vendored stdlib as the package gleam_stdlib 1.2.0 in `folder`, for a
 * store's path dependency: its Gleam sources with the JavaScript FFI, and the
 * Erlang FFI of the vendored Erlang side, so it builds for both targets with
 * no hex.pm.
 */
export function writeStdlibPackage(folder: string): void {
  cpSync(vendorPaths.stdlibSources, path.join(folder, 'src'), { recursive: true });
  cpSync(path.join(vendorPaths.erlangSources, 'gleam_stdlib.erl'), path.join(folder, 'src', 'gleam_stdlib.erl'));
  writeFileSync(path.join(folder, 'gleam.toml'), 'name = "gleam_stdlib"\nversion = "1.2.0"\n');
}
