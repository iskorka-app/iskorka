/**
 * Script: electron-builder's afterPack hook: check the dependencies, swap in an ffmpeg without proprietary codecs, add the native gleam.
 *
 * Created: 2026-12-09
 * Last updated: 2026-12-18 (adds the native gleam)
 * Status: active
 *
 * Purpose:
 *   Electron's own libffmpeg decodes H.264, AAC and other codecs covered by
 *   patents. Electron publishes, for every release, an ffmpeg built with the
 *   open codecs only (ffmpeg-v<version>-<platform>-<arch>.zip); the app ships
 *   that one instead. Audio and video in open formats (VP8/VP9/AV1, Opus,
 *   Vorbis, FLAC, MP3, WAV) still play in Browser tabs.
 *   The official gleam of the build's platform goes into the resources'
 *   gleam-bin/: Gleam tabs install Hex packages with it. It is not in git;
 *   scripts/fetch-gleam.mjs fetches the archive pinned beside the vendored
 *   compiler.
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
 *   and replaces one library inside the packed app. Downloads the gleam
 *   archive into packages/engine-gleam/native/ unless it is there already,
 *   and adds one executable to the packed app.
 *
 * Safety:
 *   Fails the build if the library is not where Electron keeps it, so a
 *   layout change of a new Electron cannot ship the proprietary one silently,
 *   and if the app's dependencies were not packed (esbuild's executable is
 *   missing from app.asar.unpacked).
 */

import { downloadArtifact } from '@electron/get';
import extract from 'extract-zip';
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';

import { executableName, fetchGleam } from '../../../scripts/fetch-gleam.mjs';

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

/** The folder of the app's resources in a packed app. */
function resourcesFolder(context) {
  if (context.electronPlatformName === 'darwin') return path.join(context.appOutDir, `${context.packager.appInfo.productFilename}.app`, 'Contents', 'Resources');
  return path.join(context.appOutDir, 'resources');
}

// electron-builder started without pnpm (by npx, say) detects npm, finds no
// node_modules to collect and packs the app without its dependencies, without
// a word. Such a build starts and then fails at its first draft: stop it here.
function checkDependencies(context, arch) {
  const platform = context.electronPlatformName;
  const esbuild = path.join(resourcesFolder(context), 'app.asar.unpacked', 'node_modules', '@esbuild', `${platform}-${arch}`);
  if (!existsSync(esbuild)) {
    throw new Error(`after-pack: the app has no ${path.relative(context.appOutDir, esbuild)}: were its dependencies packed? Package through pnpm (pnpm exec electron-builder).`);
  }
}

// Before the app is signed, so the Mac's ad-hoc signature of the bundle covers it.
async function addGleam(context, arch) {
  const platform = context.electronPlatformName;
  const executable = await fetchGleam({ platform, arch });
  const target = path.join(resourcesFolder(context), 'gleam-bin', executableName(platform));
  mkdirSync(path.dirname(target), { recursive: true });
  copyFileSync(executable, target);
  chmodSync(target, 0o755);
  console.log(`  • native gleam  file=${path.relative(context.appOutDir, target)}`);
}

export default async function afterPack(context) {
  const arch = ARCH_NAMES[context.arch];
  if (!arch) throw new Error(`after-pack: no ffmpeg for architecture ${context.arch}`);
  checkDependencies(context, arch);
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
  await addGleam(context, arch);
}
