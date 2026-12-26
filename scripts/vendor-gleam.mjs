#!/usr/bin/env node

/**
 * Script: Vendor the Gleam compiler, its prelude, the stdlib with a build cache, and glance.
 *
 * Created: 2026-11-25
 * Last updated: 2026-12-26 (patches glexer as well as glance)
 * Status: active
 * Owner/author: Claude (agent) for Iskorka
 *
 * Purpose:
 *   Put in packages/engine-gleam/vendor/ everything a Gleam tab needs with
 *   no network and no Gleam installed: compiler-wasm, the JavaScript prelude,
 *   gleam_stdlib's sources, its compiled JavaScript and the compiler's cache
 *   of it, the patched glance parser (with patched glexer, and splitter) compiled
 *   alongside, their licences, and a manifest with the sha256 of every file.
 *   For the BEAM target: the stdlib, gleam_erlang
 *   and gleam_otp as Gleam sources with the compiler's Erlang-target cache,
 *   their Erlang (generated and FFI) for the runner to compile with the
 *   user's OTP, and a table of their record labels.
 *
 * Context:
 *   Gleam tabs compile in the app with compiler-wasm, which never writes a
 *   build cache but reads one: with the stdlib cached a snippet
 *   compiles in ~3 ms instead of ~45 ms. Only the native `gleam` of the same
 *   version writes that cache, so this script runs it once here, at vendoring
 *   time, and the app ships the result.
 *
 * Why this exists:
 *   The cache must come from exactly these stdlib sources: the compiler never
 *   checks (every file of the wasm's virtual file system is dated 1991), so a
 *   cache from other sources would be taken silently. One script makes both,
 *   and packages/engine-gleam/test/vendor.test.ts holds the files to the
 *   manifest it writes.
 *
 * When to use:
 *   When the pinned Gleam or gleam_stdlib version changes: update the
 *   versions and sha256 below, run it, commit packages/engine-gleam/vendor/.
 *   Also when a patch in packages/engine-gleam/glance-fork/ changes.
 *
 * When not to use:
 *   Not in CI and not at app build time: the vendored files are committed so
 *   neither needs the network. Not on Windows (it relies on `tar` and runs
 *   the native compiler built for macOS or Linux).
 *
 * Inputs (downloads, each checked against the sha256 pinned below):
 *   - github.com/gleam-lang/gleam release v1.18.1: gleam-v1.18.1-browser.tar.gz,
 *     the native gleam for this host, gleam-licences.html, and the CycloneDX
 *     SBOM of the compiler's archive and of every native one
 *   - raw.githubusercontent.com gleam-lang/gleam v1.18.1: LICENCE,
 *     compiler-core/templates/prelude.mjs
 *   - repo.hex.pm: gleam_stdlib-1.3.2.tar, glance-7.0.0.tar,
 *     glexer-2.5.0.tar, splitter-1.3.0.tar, gleam_erlang-1.3.0.tar,
 *     gleam_otp-1.3.0.tar
 *   - packages/engine-gleam/glance-fork/glance.patch and glexer.patch (in the
 *     repository)
 *
 * Outputs:
 *   - packages/engine-gleam/vendor/ (replaced as a whole):
 *       compiler/     gleam_wasm.js, gleam_wasm_bg.wasm, their .d.ts
 *       js/           prelude.mjs; library/ — the JavaScript of the stdlib and
 *                     of glance, glexer and splitter, as the compiled modules
 *                     of a package named `library` import it
 *       stdlib/src/   .gleam and .mjs sources the compiler project gets
 *       stdlib/cache/ the native compiler's .cache and .cache_meta files
 *       erlang/src/   .gleam of stdlib, gleam_erlang, gleam_otp, and their FFI
 *                     .erl: the compiler's project for the Erlang target
 *       erlang/cache/ its cache, from a native `gleam build --target erlang`
 *       erlang/erl/   the Erlang of that build (generated and FFI), which the
 *                     BEAM runner compiles with the user's OTP
 *       erlang/labels.json  record tag/arity → variant and labels, for values
 *       licences/     LICENCE of gleam, gleam_stdlib, glance, glexer, splitter,
 *                     gleam_erlang and gleam_otp
 *                     (the standard Apache-2.0 text: it ships none),
 *                     gleam-licences.html, and gleam-crates-other-builds.txt:
 *                     the crates of the SBOMs that page does not list
 *       manifest.json versions, downloads, the native gleam archive of each
 *                     platform and the sha256 of every file
 *   - JSON log lines on stdout/stderr and a final summary
 *
 * Side effects:
 *   - Downloads into a temporary folder under the OS temp directory
 *   - Builds the stdlib in /tmp/iskorka-vendor-gleam: a fixed folder,
 *     because the cache records the path it was built in
 *   - Replaces packages/engine-gleam/vendor/ only once everything is built
 *
 * Safety:
 *   - --dry-run builds everything and reports the manifest without touching
 *     the repository
 *   - A failed or interrupted run leaves the vendored files as they were
 *   - No secrets involved; downloads are public
 *
 * Idempotency:
 *   Safe to rerun. The same inputs give the same files except in
 *   stdlib/cache/: the compiler writes hash maps into the .cache (and some
 *   .cache_meta) files in no fixed order, so their bytes change from build
 *   to build while saying the same. Run it only when a version or a patch
 *   changes, and commit what it writes as one set.
 *
 * Resume:
 *   Not applicable: a run takes seconds; rerun it.
 *
 * Environment:
 *   macOS or Linux with `tar`, `patch` and Erlang/OTP (`erlc`, for the native
 *   Erlang build) on PATH, and network access.
 *
 * Usage:
 *   node scripts/vendor-gleam.mjs --dry-run
 *   node scripts/vendor-gleam.mjs
 *
 * Related:
 *   - docs/third-party/gleam.md
 *   - packages/engine-gleam/glance-fork/README.md
 *   - packages/engine-gleam/test/vendor.test.ts
 *   - scripts/README.md
 *
 * Removal/deprecation:
 *   Keep while the app ships a vendored Gleam compiler.
 */

import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { cratesMissingFromPage } from './check-gleam-licenses.mjs';

const SCRIPT_NAME = 'vendor-gleam.mjs';
const GLEAM_VERSION = '1.18.1';
const STDLIB_VERSION = '1.3.2';
const RELEASE = `https://github.com/gleam-lang/gleam/releases/download/v${GLEAM_VERSION}`;
const RAW = `https://raw.githubusercontent.com/gleam-lang/gleam/v${GLEAM_VERSION}`;

const DOWNLOADS = {
  compiler: { url: `${RELEASE}/gleam-v${GLEAM_VERSION}-browser.tar.gz`, sha256: '0819e0b9aaa835e321e13815ad13eab88ca0fb5e2f7d2959535826fd09e384d2' },
  licences: { url: `${RELEASE}/gleam-licences.html`, sha256: 'cedd253d30e029f8540d0d83371b70b067a71ae823feeda9251b275b5cc6110b' },
  licence: { url: `${RAW}/LICENCE`, sha256: 'c71d239df91726fc519c6eb72d318ec65820627232b2f796219e87dcf35d0ab4' },
  prelude: { url: `${RAW}/compiler-core/templates/prelude.mjs`, sha256: '90bdfff5f22caa4e0df1f831e0f754eb31d1425230a4f3725e5a5be846aef9ee' },
  stdlib: { url: `https://repo.hex.pm/tarballs/gleam_stdlib-${STDLIB_VERSION}.tar`, sha256: '04442c1ccacfab10349d5cc4fca0ce6bef23234731499be2e24fddfd0f9dfaf3' },
  glance: { url: 'https://repo.hex.pm/tarballs/glance-7.0.0.tar', sha256: 'ea52986965408d43003a1760e41457493eb96098de193e6ad8646930ec190cb9' },
  glexer: { url: 'https://repo.hex.pm/tarballs/glexer-2.5.0.tar', sha256: 'd423cf63b8d4f9654ef53d0af4904b249eb0679bd41c63440170ac508c9cc65e' },
  splitter: { url: 'https://repo.hex.pm/tarballs/splitter-1.3.0.tar', sha256: '8f1485306e0d59168a39e12ed8844f9f616ec59c3c63afcfdae04dbd68690cbc' },
  gleam_erlang: { url: 'https://repo.hex.pm/tarballs/gleam_erlang-1.3.0.tar', sha256: '1124ad3aa21143e5af0fc5cf3d9529f6db8ca03e43a55711b60b6b7b3874375c' },
  gleam_otp: { url: 'https://repo.hex.pm/tarballs/gleam_otp-1.3.0.tar', sha256: 'de4ca6850842f0266ee95317a25dd6a0a0f20cdfab7c0adc2e63251d7c3c72ec' },
};
/**
 * The SBOM beside the compiler's archive and beside each native one. The
 * release's gleam-licences.html lists the crates of its Linux build; the
 * crates of the others, read from these, go into OTHER_CRATES_FILE.
 */
const SBOMS = {
  compiler: { url: `${DOWNLOADS.compiler.url}.sbom.cyclonedx.json`, sha256: '98348c38e1f66379bafcaf07a7a725c24230c68e830cf32b0194ff437764aad0' },
  'darwin-arm64': { url: `${RELEASE}/gleam-v${GLEAM_VERSION}-aarch64-apple-darwin.tar.gz.sbom.cyclonedx.json`, sha256: 'fedd9ca1e220a4c035b3e414d600993a1e516965f5dc7ffb957774240232c62b' },
  'darwin-x64': { url: `${RELEASE}/gleam-v${GLEAM_VERSION}-x86_64-apple-darwin.tar.gz.sbom.cyclonedx.json`, sha256: '911f42a91402c100d6b02be9a89ea784024287ae37b8d1c78b41cadff399558c' },
  'linux-x64': { url: `${RELEASE}/gleam-v${GLEAM_VERSION}-x86_64-unknown-linux-musl.tar.gz.sbom.cyclonedx.json`, sha256: '953c3e980ad67dbafe25bb1e54212da8e0640770e2eb541601d9cd3c4e2d4428' },
  'linux-arm64': { url: `${RELEASE}/gleam-v${GLEAM_VERSION}-aarch64-unknown-linux-musl.tar.gz.sbom.cyclonedx.json`, sha256: 'cccced6d4228978c2738f0a06e5d66f73a0cab25eb22b392e1085c2907a757de' },
  'win32-x64': { url: `${RELEASE}/gleam-v${GLEAM_VERSION}-x86_64-pc-windows-msvc.zip.sbom.cyclonedx.json`, sha256: '1a77313f014f66731a759ecef8c20fc31d765815ae031821633d209753c97f4e' },
};
const OTHER_CRATES_FILE = 'gleam-crates-other-builds.txt';

/** The text of OTHER_CRATES_FILE: one crate a line, with its license expression. */
function otherCratesText(crates) {
  const width = Math.max(...crates.map(({ name, version }) => `${name}@${version}`.length));
  return [
    `Rust crates in Gleam ${GLEAM_VERSION} that gleam-licences.html does not list.`,
    '',
    "That page lists the crates of gleam's Linux build. These are the other",
    'crates of the SBOMs the Gleam release publishes beside the archives the app',
    'takes: those of the macOS, Windows and browser builds, and some used only',
    'while building. The text of each license is the one of the same name in',
    'gleam-licences.html. A crate\'s sources: https://crates.io/crates/<name>/<version>.',
    '',
    ...crates.map(({ name, version, license }) => `${`${name}@${version}`.padEnd(width)}  ${license}`),
    '',
  ].join('\n');
}

/** Hex packages whose sources go into the build, glance's and glexer's after their patches. */
const HEX_PACKAGES = ['stdlib', 'glance', 'glexer', 'splitter', 'gleam_erlang', 'gleam_otp'];
/** The packages a BEAM tab may import; the JS build leaves the last two out. */
const BEAM_PACKAGES = ['stdlib', 'gleam_erlang', 'gleam_otp'];
const JS_PACKAGES = ['stdlib', 'glance', 'glexer', 'splitter'];

/**
 * The native compiler, by `${process.platform}-${process.arch}`: this script
 * runs the host's to write the cache, and the manifest pins all of them for
 * scripts/fetch-gleam.mjs, which puts the one of each app build beside it.
 */
const NATIVE_GLEAM = {
  'darwin-arm64': { url: `${RELEASE}/gleam-v${GLEAM_VERSION}-aarch64-apple-darwin.tar.gz`, sha256: '1aae21fd5c70b89e0972427934a13b33886efa7f08bf428e1baee5ebd10d1753' },
  'darwin-x64': { url: `${RELEASE}/gleam-v${GLEAM_VERSION}-x86_64-apple-darwin.tar.gz`, sha256: 'bd5017621ad5b7509568d5d004a2c1d5fb8f70e7555b1abdb62f35908c0ee1b6' },
  'linux-x64': { url: `${RELEASE}/gleam-v${GLEAM_VERSION}-x86_64-unknown-linux-musl.tar.gz`, sha256: '4955a38c2e8c99457458e2471472ccd5ee3c45bd7637a315ce33bccf0dd75d9e' },
  'linux-arm64': { url: `${RELEASE}/gleam-v${GLEAM_VERSION}-aarch64-unknown-linux-musl.tar.gz`, sha256: 'ea08a64846677f36da7f2e9163c4393dd9a9dee814d13a8fb28fbe7dcbf32f6d' },
  'win32-x64': { url: `${RELEASE}/gleam-v${GLEAM_VERSION}-x86_64-pc-windows-msvc.zip`, sha256: '1702b597e27486be7eb5fd8d3624eeca7ae5e183009e01ae2550b8a9b2a96a44' },
};

/** The compiler-wasm files the app loads; the archive's README, package.json and .gitignore stay out. */
const COMPILER_FILES = ['gleam_wasm.js', 'gleam_wasm_bg.wasm', 'gleam_wasm.d.ts', 'gleam_wasm_bg.wasm.d.ts'];
/** The cache records this path; a fixed one keeps the vendored bytes the same from run to run. */
const BUILD_ROOT = '/tmp/iskorka-vendor-gleam';
const ERLANG_BUILD_ROOT = '/tmp/iskorka-vendor-gleam-erlang';
/**
 * The stdlib sources' modification time for the build, recorded in each
 * .cache_meta: fixed so the build does not depend on when it ran, and later
 * than the 1991 date compiler-wasm gives every file, so the cache counts as
 * fresh.
 */
const SOURCE_MTIME = new Date('2001-01-01T00:00:00Z');
/** compiler-wasm names its one package `library`; the cache and the imports must say the same. */
const PACKAGE_NAME = 'library';
const PACKAGE_DIRECTORY = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'packages', 'engine-gleam');
const VENDOR_DIRECTORY = path.join(PACKAGE_DIRECTORY, 'vendor');
/** Our changes to Hex packages, by package. */
const PATCHES = {
  glance: path.join(PACKAGE_DIRECTORY, 'glance-fork', 'glance.patch'),
  glexer: path.join(PACKAGE_DIRECTORY, 'glance-fork', 'glexer.patch'),
};
/** The stdlib's modules in the cache; glance's stay out, the compiler project never gets their sources. */
const STDLIB_CACHE_FILE = /^gleam@.*\.cache(_meta)?$/;

const DOWNLOAD_TIMEOUT_MS = 120_000;
const DOWNLOAD_ATTEMPTS = 3;
const RETRY_BASE_MS = 1000;

const EXIT_OK = 0;
const EXIT_ERROR = 1;
const EXIT_INTERRUPTED = 130;

function createRunId(date = new Date()) {
  const stamp = date.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, '').replace('T', '-');
  return `${stamp}-${crypto.randomBytes(3).toString('hex')}`;
}

const runId = createRunId();
const startedAt = new Date();

function log(level, event, data = {}) {
  const line = JSON.stringify({ ts: new Date().toISOString(), level, event, script: SCRIPT_NAME, run_id: runId, ...data });
  if (level === 'error' || level === 'warn') console.error(line);
  else console.log(line);
}

const sha256 = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Downloads one pinned file with retries and checks its sha256; returns its bytes. */
async function download(name, { url, sha256: expected }) {
  for (let attempt = 1; attempt <= DOWNLOAD_ATTEMPTS; attempt += 1) {
    const started = performance.now();
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS) });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const bytes = Buffer.from(await response.arrayBuffer());
      const actual = sha256(bytes);
      // A wrong checksum is not transient: retrying would only fetch the same bytes.
      if (actual !== expected) throw Object.assign(new Error(`sha256 ${actual}, expected ${expected}`), { permanent: true });
      log('info', 'download_completed', { name, url, bytes: bytes.length, duration_ms: Math.round(performance.now() - started), attempt });
      return bytes;
    } catch (error) {
      const last = attempt === DOWNLOAD_ATTEMPTS || error.permanent;
      log(last ? 'error' : 'warn', last ? 'download_failed' : 'download_retry', { name, url, attempt, reason: error.message });
      if (last) throw error;
      await sleep(RETRY_BASE_MS * 2 ** (attempt - 1) + Math.random() * RETRY_BASE_MS);
    }
  }
  throw new Error(`unreachable: ${name}`);
}

function parseArgs(argv) {
  const options = { dryRun: false };
  for (const flag of argv) {
    if (flag === '--dry-run') options.dryRun = true;
    else throw new Error(`unknown argument: ${flag}`);
  }
  return options;
}

const untar = (archive, into, ...flags) => {
  fs.mkdirSync(into, { recursive: true });
  execFileSync('tar', [...flags, '-xf', archive, '-C', into]);
};

function copyFiles(from, to, keep) {
  const copied = [];
  for (const entry of fs.readdirSync(from, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile() || !keep(entry.name)) continue;
    const source = path.join(entry.parentPath, entry.name);
    const target = path.join(to, path.relative(from, source));
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.copyFileSync(source, target);
    copied.push(target);
  }
  return copied;
}

/** Every file under `root`, by its path with forward slashes, to its sha256; sorted so the manifest diffs cleanly. */
function hashTree(root) {
  const files = fs
    .readdirSync(root, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => path.relative(root, path.join(entry.parentPath, entry.name)).split(path.sep).join('/'))
    .sort();
  return Object.fromEntries(files.map((file) => [file, sha256(fs.readFileSync(path.join(root, file)))]));
}

/** The compiler's to_snake_case (compiler-core/src/strings.rs, v1.18.1): how a variant names its record's tag atom. */
function snakeCase(name) {
  let out = '';
  let boundary = true;
  for (const char of name) {
    if (char === '_' || char === ' ') {
      boundary = true;
      continue;
    }
    if (char !== char.toLowerCase()) boundary = true;
    if (boundary) {
      if (out !== '') out += '_';
      boundary = false;
    }
    out += char.toLowerCase();
  }
  return out;
}

/**
 * Record labels of the BEAM packages' custom types, by `tag/arity`, parsed
 * with the glance just built: on the BEAM a record is a tuple and its labels
 * are gone, so the runner names fields from this.
 * A key two variants share keeps both; the runner then writes by position.
 */
async function recordLabels(glanceModule, sourceRoot) {
  const glance = await import(pathToFileURL(glanceModule).href);
  const field = (value, key) => Reflect.get(value, key);
  const table = {};
  const files = fs.readdirSync(sourceRoot, { recursive: true }).map(String).filter((file) => file.endsWith('.gleam')).sort();
  for (const file of files) {
    const parsed = glance.module(fs.readFileSync(path.join(sourceRoot, file), 'utf8'));
    if (!parsed.isOk()) throw new Error(`glance could not parse ${file}`);
    const module = file.replace(/\.gleam$/, '').split(path.sep).join('/');
    for (const definition of field(parsed[0], 'custom_types').toArray()) {
      for (const variant of field(field(definition, 'definition'), 'variants').toArray()) {
        const fields = field(variant, 'fields').toArray();
        const name = field(variant, 'name');
        const labels = fields.map((item) => (item instanceof glance.LabelledVariantField ? field(item, 'label') : null));
        const key = `${snakeCase(name)}/${fields.length + 1}`;
        (table[key] ??= []).push({ module, variant: name, labels });
      }
    }
  }
  return Object.fromEntries(Object.entries(table).sort(([a], [b]) => a.localeCompare(b)));
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  const host = `${process.platform}-${process.arch}`;
  const native = NATIVE_GLEAM[host];
  log('info', 'script_started', { cwd: process.cwd(), dry_run: options.dryRun, host, gleam: GLEAM_VERSION, stdlib: STDLIB_VERSION, vendor_directory: VENDOR_DIRECTORY, build_root: BUILD_ROOT });
  if (!native || process.platform === 'win32') throw new Error(`cannot vendor on ${host}; run this on macOS or Linux`);

  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'iskorka-vendor-gleam-'));
  cleanup.push(() => fs.rmSync(work, { recursive: true, force: true }));
  const staging = `${VENDOR_DIRECTORY}.staging-${process.pid}`;
  cleanup.push(() => fs.rmSync(staging, { recursive: true, force: true }));
  fs.rmSync(staging, { recursive: true, force: true });

  log('info', 'phase_started', { phase: 'download' });
  const files = {};
  const sboms = Object.fromEntries(Object.entries(SBOMS).map(([platform, pinned]) => [`sbom-${platform}`, pinned]));
  for (const [name, pinned] of Object.entries({ ...DOWNLOADS, native, ...sboms })) {
    files[name] = path.join(work, 'downloads', path.basename(new URL(pinned.url).pathname));
    fs.mkdirSync(path.dirname(files[name]), { recursive: true });
    fs.writeFileSync(files[name], await download(name, pinned));
  }

  log('info', 'phase_started', { phase: 'unpack' });
  untar(files.compiler, path.join(work, 'compiler'), '-z');
  untar(files.native, path.join(work, 'native'), '-z');
  // A Hex tarball holds metadata and contents.tar.gz with the package's files.
  for (const name of HEX_PACKAGES) {
    untar(files[name], path.join(work, 'hex', name));
    untar(path.join(work, 'hex', name, 'contents.tar.gz'), path.join(work, name), '-z');
  }
  for (const [name, patch] of Object.entries(PATCHES)) {
    execFileSync('patch', ['-p1', '-s', '-d', path.join(work, name), '-i', patch]);
    log('info', 'package_patched', { package: name, patch: path.relative(process.cwd(), patch), sha256: sha256(fs.readFileSync(patch)) });
  }

  log('info', 'phase_started', { phase: 'build_stdlib' });
  // Only the Gleam sources and the JavaScript FFI: the Hex package also carries
  // the Erlang it generated (gleam@list.erl…), which clashes with the modules.
  const isSource = (name) => name.endsWith('.gleam') || name.endsWith('.mjs');
  const project = path.join(BUILD_ROOT, PACKAGE_NAME);
  fs.rmSync(BUILD_ROOT, { recursive: true, force: true });
  cleanup.push(() => fs.rmSync(BUILD_ROOT, { recursive: true, force: true }));
  const sources = JS_PACKAGES.flatMap((name) => copyFiles(path.join(work, name, 'src'), path.join(project, 'src'), isSource));
  for (const source of sources) fs.utimesSync(source, SOURCE_MTIME, SOURCE_MTIME);
  fs.writeFileSync(path.join(project, 'gleam.toml'), `name = "${PACKAGE_NAME}"\nversion = "1.0.0"\ntarget = "javascript"\n`);
  const buildStarted = performance.now();
  execFileSync(path.join(work, 'native', 'gleam'), ['build', '--target', 'javascript'], { cwd: project, stdio: ['ignore', 'pipe', 'pipe'] });
  log('info', 'stdlib_built', { sources: sources.length, duration_ms: Math.round(performance.now() - buildStarted) });

  const built = path.join(project, 'build', 'dev', 'javascript');
  const builtPrelude = fs.readFileSync(path.join(built, 'prelude.mjs'));
  if (sha256(builtPrelude) !== DOWNLOADS.prelude.sha256) throw new Error('the native build wrote another prelude.mjs than the pinned one');

  log('info', 'phase_started', { phase: 'build_erlang' });
  // Gleam sources and the hand-written FFI; the Erlang Hex generated
  // (gleam@….erl) is left out: this build writes its own, from 1.18.1.
  const isErlangSource = (name) => name.endsWith('.gleam') || (name.endsWith('.erl') && !name.startsWith('gleam@'));
  const erlangProject = path.join(ERLANG_BUILD_ROOT, PACKAGE_NAME);
  fs.rmSync(ERLANG_BUILD_ROOT, { recursive: true, force: true });
  cleanup.push(() => fs.rmSync(ERLANG_BUILD_ROOT, { recursive: true, force: true }));
  const erlangSources = BEAM_PACKAGES.flatMap((name) => copyFiles(path.join(work, name, 'src'), path.join(erlangProject, 'src'), isErlangSource));
  for (const source of erlangSources) fs.utimesSync(source, SOURCE_MTIME, SOURCE_MTIME);
  fs.writeFileSync(path.join(erlangProject, 'gleam.toml'), `name = "${PACKAGE_NAME}"\nversion = "1.0.0"\ntarget = "erlang"\n`);
  const erlangStarted = performance.now();
  execFileSync(path.join(work, 'native', 'gleam'), ['build', '--target', 'erlang'], { cwd: erlangProject, stdio: ['ignore', 'pipe', 'pipe'] });
  log('info', 'erlang_built', { sources: erlangSources.length, duration_ms: Math.round(performance.now() - erlangStarted) });
  const erlangBuilt = path.join(erlangProject, 'build', 'dev', 'erlang', PACKAGE_NAME);

  log('info', 'phase_started', { phase: 'assemble' });
  for (const file of COMPILER_FILES) {
    fs.mkdirSync(path.join(staging, 'compiler'), { recursive: true });
    fs.copyFileSync(path.join(work, 'compiler', file), path.join(staging, 'compiler', file));
  }
  fs.mkdirSync(path.join(staging, 'js'), { recursive: true });
  fs.copyFileSync(files.prelude, path.join(staging, 'js', 'prelude.mjs'));
  copyFiles(path.join(built, PACKAGE_NAME), path.join(staging, 'js', PACKAGE_NAME), (name) => name.endsWith('.mjs'));
  copyFiles(path.join(work, 'stdlib', 'src'), path.join(staging, 'stdlib', 'src'), isSource);
  copyFiles(path.join(built, PACKAGE_NAME, '_gleam_artefacts'), path.join(staging, 'stdlib', 'cache'), (name) => STDLIB_CACHE_FILE.test(name));
  fs.mkdirSync(path.join(staging, 'licences'), { recursive: true });
  fs.copyFileSync(files.licence, path.join(staging, 'licences', 'gleam-LICENCE'));
  fs.copyFileSync(files.licences, path.join(staging, 'licences', 'gleam-licences.html'));
  const otherCrates = cratesMissingFromPage(
    Object.keys(sboms).map((name) => JSON.parse(fs.readFileSync(files[name], 'utf8'))),
    fs.readFileSync(files.licences, 'utf8'),
  );
  fs.writeFileSync(path.join(staging, 'licences', OTHER_CRATES_FILE), otherCratesText(otherCrates));
  log('info', 'other_crates_listed', { file: OTHER_CRATES_FILE, crates: otherCrates.length });
  fs.copyFileSync(path.join(work, 'stdlib', 'LICENCE'), path.join(staging, 'licences', 'gleam_stdlib-LICENCE'));
  fs.copyFileSync(path.join(work, 'glance', 'LICENCE'), path.join(staging, 'licences', 'glance-LICENCE'));
  fs.copyFileSync(path.join(work, 'glexer', 'LICENSE'), path.join(staging, 'licences', 'glexer-LICENSE'));
  // splitter ships no licence file; its gleam.toml says Apache-2.0, and gleam's LICENCE is that licence's standard text.
  fs.copyFileSync(files.licence, path.join(staging, 'licences', 'splitter-LICENCE'));
  fs.copyFileSync(path.join(work, 'gleam_erlang', 'LICENSE'), path.join(staging, 'licences', 'gleam_erlang-LICENSE'));
  fs.copyFileSync(path.join(work, 'gleam_otp', 'LICENCE'), path.join(staging, 'licences', 'gleam_otp-LICENCE'));

  copyFiles(path.join(erlangProject, 'src'), path.join(staging, 'erlang', 'src'), isErlangSource);
  copyFiles(path.join(erlangBuilt, '_gleam_artefacts'), path.join(staging, 'erlang', 'cache'), (name) => /\.cache(_meta)?$/.test(name));
  copyFiles(path.join(erlangBuilt, '_gleam_artefacts'), path.join(staging, 'erlang', 'erl'), (name) => name.endsWith('.erl'));
  const labels = await recordLabels(path.join(staging, 'js', PACKAGE_NAME, 'glance.mjs'), path.join(staging, 'erlang', 'src'));
  fs.writeFileSync(path.join(staging, 'erlang', 'labels.json'), `${JSON.stringify(labels, null, 2)}\n`);
  log('info', 'erlang_assembled', { erl: fs.readdirSync(path.join(staging, 'erlang', 'erl')).length, records: Object.keys(labels).length });

  const manifest = {
    generatedBy: `scripts/${SCRIPT_NAME}`,
    gleam: GLEAM_VERSION,
    gleamStdlib: STDLIB_VERSION,
    packageName: PACKAGE_NAME,
    downloads: Object.fromEntries(Object.entries(DOWNLOADS).map(([name, { url, sha256: hash }]) => [name, { url, sha256: hash }])),
    nativeGleam: NATIVE_GLEAM,
    sboms: SBOMS,
    patches: Object.fromEntries(
      Object.entries(PATCHES).map(([name, patch]) => [name, { path: `packages/engine-gleam/glance-fork/${path.basename(patch)}`, sha256: sha256(fs.readFileSync(patch)) }]),
    ),
    files: hashTree(staging),
  };
  fs.writeFileSync(path.join(staging, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
  const fileCount = Object.keys(manifest.files).length;
  const bytes = Object.keys(manifest.files).reduce((sum, file) => sum + fs.statSync(path.join(staging, file)).size, 0);
  log('info', 'assembled', { files: fileCount, bytes });

  if (options.dryRun) {
    log('info', 'dry_run_skipped_write', { would_replace: VENDOR_DIRECTORY });
  } else {
    // Swapped in whole: an interrupted run never leaves half a vendor folder.
    const previous = `${VENDOR_DIRECTORY}.previous-${process.pid}`;
    if (fs.existsSync(VENDOR_DIRECTORY)) fs.renameSync(VENDOR_DIRECTORY, previous);
    fs.renameSync(staging, VENDOR_DIRECTORY);
    fs.rmSync(previous, { recursive: true, force: true });
    log('info', 'vendor_written', { path: VENDOR_DIRECTORY, files: fileCount, bytes });
  }
  return { files: fileCount, bytes };
}

const cleanup = [];
const runCleanup = () => {
  for (const step of cleanup.reverse()) {
    try {
      step();
    } catch (error) {
      log('warn', 'cleanup_failed', { reason: error.message });
    }
  }
};

const finish = (status, extra) => {
  const finishedAt = new Date();
  log(status === 'completed' ? 'info' : 'error', 'script_finished', {
    status,
    started_at: startedAt.toISOString(),
    finished_at: finishedAt.toISOString(),
    duration_ms: finishedAt.getTime() - startedAt.getTime(),
    vendor_directory: VENDOR_DIRECTORY,
    ...extra,
  });
};

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    runCleanup();
    finish('interrupted', { signal, note: 'the vendored files were left as they were; rerun the script' });
    process.exit(EXIT_INTERRUPTED);
  });
}

try {
  const result = await main();
  runCleanup();
  finish('completed', result);
  process.exitCode = EXIT_OK;
} catch (error) {
  runCleanup();
  finish('failed', { reason: error.message });
  process.exitCode = EXIT_ERROR;
}
