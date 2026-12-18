#!/usr/bin/env node

/**
 * Script: Fetch the native gleam that ships with the app, for one platform.
 *
 * Created: 2026-12-18
 * Status: active
 * Owner/author: Claude (agent) for Iskorka
 *
 * Purpose:
 *   Put the official `gleam` executable of one platform and architecture in
 *   packages/engine-gleam/native/<platform>-<arch>/: the archive of the Gleam
 *   release pinned in packages/engine-gleam/vendor/manifest.json
 *   (`nativeGleam`), checked against its sha256 and unpacked.
 *
 * Context:
 *   Gleam tabs import Hex packages: the app runs this `gleam` to resolve,
 *   download and build them, and its compiler-wasm compiles a tab against
 *   that build. The build's cache is read only by a compiler-wasm of the same
 *   version, so the executable and the vendored compiler are pinned in one
 *   manifest, which scripts/vendor-gleam.mjs writes.
 *
 * Why this exists:
 *   Five executables of ~25 MB each do not belong in git. Every app build
 *   takes the one of its platform from here (apps/desktop/build/after-pack.mjs),
 *   and the tests of packages/engine-gleam take the host's.
 *
 * When to use:
 *   Runs by itself before the engine-gleam tests (vitest globalSetup) and in
 *   every electron-builder build. By hand: to have the host's gleam for
 *   `pnpm start`, or another platform's for a cross build.
 *
 * When not to use:
 *   Not to change the Gleam version: that is scripts/vendor-gleam.mjs, which
 *   pins these archives together with the compiler.
 *
 * Inputs:
 *   - packages/engine-gleam/vendor/manifest.json (`nativeGleam`)
 *   - github.com/gleam-lang/gleam release archive of the platform (.tar.gz;
 *     .zip for Windows)
 *
 * Outputs:
 *   - packages/engine-gleam/native/<platform>-<arch>/gleam (gleam.exe on
 *     Windows) and archive.sha256, the sha256 of the archive it came from
 *   - JSON log lines on stdout/stderr and a final summary
 *
 * Side effects:
 *   - Downloads one archive (~9 MB) into a staging folder beside the output
 *   - Replaces the platform's folder under native/ (gitignored)
 *
 * Safety:
 *   - The archive is checked against the pinned sha256 before anything is
 *     unpacked; a mismatch fails the run and leaves the folder as it was
 *   - No secrets involved; the download is public
 *
 * Idempotency:
 *   Safe to rerun. When the executable is there and archive.sha256 names the
 *   pinned archive, nothing is downloaded.
 *
 * Resume:
 *   Not applicable: one download of seconds; rerun it.
 *
 * Environment:
 *   Network access; `tar` (on Windows the system's, which reads .zip).
 *
 * Usage:
 *   node scripts/fetch-gleam.mjs
 *   node scripts/fetch-gleam.mjs --platform darwin --arch x64
 *
 * Related:
 *   - scripts/vendor-gleam.mjs
 *   - apps/desktop/build/after-pack.mjs
 *   - packages/engine-gleam/src/native-gleam.ts
 *   - docs/third-party/gleam.md
 *
 * Removal/deprecation:
 *   Keep while the app ships the native gleam.
 */

import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const SCRIPT_NAME = 'fetch-gleam.mjs';
const PACKAGE_DIRECTORY = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'packages', 'engine-gleam');
const MANIFEST = path.join(PACKAGE_DIRECTORY, 'vendor', 'manifest.json');
const NATIVE_DIRECTORY = path.join(PACKAGE_DIRECTORY, 'native');
const STAMP = 'archive.sha256';

const DOWNLOAD_TIMEOUT_MS = 120_000;
const DOWNLOAD_ATTEMPTS = 3;
const RETRY_BASE_MS = 1000;

const EXIT_OK = 0;
const EXIT_ERROR = 1;

function createRunId(date = new Date()) {
  const stamp = date.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, '').replace('T', '-');
  return `${stamp}-${crypto.randomBytes(3).toString('hex')}`;
}

const runId = createRunId();

function log(level, event, data = {}) {
  const line = JSON.stringify({ ts: new Date().toISOString(), level, event, script: SCRIPT_NAME, run_id: runId, ...data });
  if (level === 'error' || level === 'warn') console.error(line);
  else console.log(line);
}

const sha256 = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** The executable's name on a platform. */
export const executableName = (platform) => (platform === 'win32' ? 'gleam.exe' : 'gleam');

/** Downloads the pinned archive with retries and checks its sha256; returns its bytes. */
async function download({ url, sha256: expected }) {
  for (let attempt = 1; attempt <= DOWNLOAD_ATTEMPTS; attempt += 1) {
    const started = performance.now();
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS) });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const bytes = Buffer.from(await response.arrayBuffer());
      const actual = sha256(bytes);
      // A wrong checksum is not transient: retrying would only fetch the same bytes.
      if (actual !== expected) throw Object.assign(new Error(`sha256 ${actual}, expected ${expected}`), { permanent: true });
      log('info', 'download_completed', { url, bytes: bytes.length, duration_ms: Math.round(performance.now() - started), attempt });
      return bytes;
    } catch (error) {
      const last = attempt === DOWNLOAD_ATTEMPTS || error.permanent;
      log(last ? 'error' : 'warn', last ? 'download_failed' : 'download_retry', { url, attempt, reason: error.message });
      if (last) throw error;
      await sleep(RETRY_BASE_MS * 2 ** (attempt - 1) + Math.random() * RETRY_BASE_MS);
    }
  }
  throw new Error(`unreachable: ${url}`);
}

/** Git for Windows puts its GNU tar first on PATH, and that one cannot read a .zip; the system's bsdtar can. */
export const tarCommand = () => (process.platform === 'win32' ? path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe') : 'tar');

/**
 * Puts the pinned gleam of `platform`-`arch` in its folder under `directory`
 * and returns the executable's path. `manifest` and `directory` are the
 * repository's unless a test gives its own.
 */
export async function fetchGleam({ platform = process.platform, arch = process.arch, manifest = MANIFEST, directory = NATIVE_DIRECTORY } = {}) {
  const target = `${platform}-${arch}`;
  const { gleam: version, nativeGleam } = JSON.parse(fs.readFileSync(manifest, 'utf8'));
  const pinned = nativeGleam?.[target];
  if (!pinned) throw new Error(`no gleam pinned for ${target} in ${manifest}`);
  const folder = path.join(directory, target);
  const executable = path.join(folder, executableName(platform));
  const stamp = path.join(folder, STAMP);
  log('info', 'script_started', { cwd: process.cwd(), target, gleam: version, url: pinned.url, folder });

  if (fs.existsSync(executable) && fs.existsSync(stamp) && fs.readFileSync(stamp, 'utf8').trim() === pinned.sha256) {
    log('info', 'already_present', { executable });
    return executable;
  }

  const staging = `${folder}.staging-${process.pid}`;
  fs.rmSync(staging, { recursive: true, force: true });
  fs.mkdirSync(staging, { recursive: true });
  try {
    const archive = path.join(staging, path.basename(new URL(pinned.url).pathname));
    fs.writeFileSync(archive, await download(pinned));
    // A .zip is read by its format; -z is gzip only.
    execFileSync(tarCommand(), [...(archive.endsWith('.zip') ? [] : ['-z']), '-xf', archive, '-C', staging]);
    fs.rmSync(archive);
    const unpacked = path.join(staging, executableName(platform));
    if (!fs.existsSync(unpacked)) throw new Error(`${path.basename(pinned.url)} has no ${executableName(platform)} at its top`);
    fs.chmodSync(unpacked, 0o755);
    fs.writeFileSync(path.join(staging, STAMP), `${pinned.sha256}\n`);
    // Swapped in whole: an interrupted run never leaves half a folder that passes for a fetched one.
    fs.rmSync(folder, { recursive: true, force: true });
    fs.renameSync(staging, folder);
  } finally {
    fs.rmSync(staging, { recursive: true, force: true });
  }
  log('info', 'gleam_written', { executable, bytes: fs.statSync(executable).size });
  return executable;
}

function parseArgs(argv) {
  const options = {};
  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index];
    const value = argv[index + 1];
    if ((flag === '--platform' || flag === '--arch') && value) {
      options[flag.slice(2)] = value;
      index += 1;
    } else throw new Error(`unknown argument: ${flag}`);
  }
  return options;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const startedAt = new Date();
  const finish = (status, extra) =>
    log(status === 'completed' ? 'info' : 'error', 'script_finished', { status, started_at: startedAt.toISOString(), duration_ms: Date.now() - startedAt.getTime(), ...extra });
  try {
    const executable = await fetchGleam(parseArgs(process.argv.slice(2)));
    finish('completed', { executable });
    process.exitCode = EXIT_OK;
  } catch (error) {
    finish('failed', { reason: error.message });
    process.exitCode = EXIT_ERROR;
  }
}
