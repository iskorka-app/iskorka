/**
 * Script: electron-builder's afterPack hook: swap in an ffmpeg without proprietary codecs.
 *
 * Created: 2026-12-09
 * Status: active
 *
 * Purpose:
 *   Electron's own libffmpeg decodes H.264, AAC and other codecs covered by
 *   patents. Electron publishes, for every release, an ffmpeg built with the
 *   open codecs only (ffmpeg-v<version>-<platform>-<arch>.zip); the app ships
 *   that one instead. Audio and video in open formats (VP8/VP9/AV1, Opus,
 *   Vorbis, FLAC, MP3, WAV) still play in Browser tabs.
 *
 * When it runs:
 *   On every electron-builder build (electron-builder.yml, afterPack), after
 *   the app is laid out and before it is signed and archived.
 *
 * Inputs:
 *   The packed app in context.appOutDir; the Electron version of
 *   node_modules/electron (the same Electron electronDist packs).
 *
 * Side effects:
 *   Downloads the ffmpeg zip through @electron/get, which caches it (as it
 *   caches Electron itself; ELECTRON_MIRROR and its other settings apply),
 *   and replaces one library inside the packed app.
 *
 * Safety:
 *   Fails the build if the library is not where Electron keeps it, so a
 *   layout change of a new Electron cannot ship the proprietary one silently.
 */

import { downloadArtifact } from '@electron/get';
import extract from 'extract-zip';
import { copyFileSync, existsSync, mkdtempSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';

const require = createRequire(import.meta.url);

/** electron-builder's Arch enum (builder-util), by value. */
const ARCH_NAMES = { 0: 'ia32', 1: 'x64', 2: 'armv7l', 3: 'arm64' };

/** Where Electron keeps its ffmpeg in a packed app, and the file's name in the zip. */
function ffmpegLibrary(context) {
  const { appOutDir, electronPlatformName: platform } = context;
  if (platform === 'darwin') {
    const app = `${context.packager.appInfo.productFilename}.app`;
    return {
      name: 'libffmpeg.dylib',
      target: path.join(appOutDir, app, 'Contents', 'Frameworks', 'Electron Framework.framework', 'Versions', 'A', 'Libraries', 'libffmpeg.dylib'),
    };
  }
  if (platform === 'win32') return { name: 'ffmpeg.dll', target: path.join(appOutDir, 'ffmpeg.dll') };
  return { name: 'libffmpeg.so', target: path.join(appOutDir, 'libffmpeg.so') };
}

export default async function afterPack(context) {
  const arch = ARCH_NAMES[context.arch];
  if (!arch) throw new Error(`after-pack: no ffmpeg for architecture ${context.arch}`);
  const { version } = require('electron/package.json');
  const library = ffmpegLibrary(context);
  if (!existsSync(library.target)) throw new Error(`after-pack: Electron's ffmpeg is not at ${library.target}`);

  const zip = await downloadArtifact({ version, artifactName: 'ffmpeg', platform: context.electronPlatformName, arch });
  const unpacked = mkdtempSync(path.join(os.tmpdir(), 'iskorka-ffmpeg-'));
  try {
    await extract(zip, { dir: unpacked });
    const replacement = path.join(unpacked, library.name);
    if (!existsSync(replacement)) throw new Error(`after-pack: ${path.basename(zip)} has no ${library.name}`);
    copyFileSync(replacement, library.target);
    console.log(`  • ffmpeg without proprietary codecs  file=${path.relative(context.appOutDir, library.target)} electron=${version}`);
  } finally {
    rmSync(unpacked, { recursive: true, force: true });
  }
}
