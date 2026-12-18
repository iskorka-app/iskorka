import path from 'node:path';
import { fileURLToPath } from 'node:url';

// The official gleam of the same version as the vendored compiler-wasm: it
// resolves, downloads and builds Hex packages, and compiler-wasm compiles a
// tab against that build. scripts/fetch-gleam.mjs puts each platform's in
// native/<platform>-<arch>/ (not in git); the app ships its own platform's
// in its resources.

/** The package's native/, as scripts/fetch-gleam.mjs fills it. */
export const NATIVE_DIRECTORY = fileURLToPath(new URL('../native/', import.meta.url));

export const gleamExecutableName = (platform: NodeJS.Platform = process.platform): string => (platform === 'win32' ? 'gleam.exe' : 'gleam');

/** This machine's gleam under native/: for tests and an unpackaged app. */
export const hostGleamPath = (): string => path.join(NATIVE_DIRECTORY, `${process.platform}-${process.arch}`, gleamExecutableName());
