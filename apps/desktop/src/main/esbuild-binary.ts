import { createRequire } from 'node:module';
import path from 'node:path';

// Not `require`: electron-vite puts a `const require` shim at the top of the
// built main, and a second declaration of it in the bundle is a SyntaxError.
const requireFromMain = createRequire(import.meta.url);

/** esbuild's package for this platform and the executable in it, as esbuild names them (lib/main.js). */
function executableSpecifier(platform: NodeJS.Platform, arch: string): string {
  return platform === 'win32' ? `@esbuild/win32-${arch}/esbuild.exe` : `@esbuild/${platform}-${arch}/bin/esbuild`;
}

/**
 * Where a packaged app keeps esbuild's executable.
 * esbuild starts it with spawn, which cannot run a file inside app.asar
 * ("spawn ENOTDIR"); electron-builder unpacks it next to the archive
 * (asarUnpack), and esbuild takes the path from ESBUILD_BINARY_PATH.
 */
export function unpackedEsbuildBinary(): string {
  const inArchive = requireFromMain.resolve(executableSpecifier(process.platform, process.arch));
  return inArchive.replace(`app.asar${path.sep}`, `app.asar.unpacked${path.sep}`);
}
