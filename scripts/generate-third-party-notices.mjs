#!/usr/bin/env node

/**
 * Script: Generate the third-party notices the desktop app shows in Settings → About.
 *
 * Created: 2026-12-09
 * Status: active
 * Owner/author: Claude (agent) for Iskorka
 *
 * Purpose:
 *   Write one JSON file with everything the packaged app ships from others:
 *   name, version, license, homepage and the full license and notice texts.
 *   The app reads it at runtime and lists it in Settings → About.
 *
 * Context:
 *   MIT, Apache-2.0, BSD and most other licenses of the app's dependencies
 *   ask for their texts to travel with the software. The app ships its
 *   production npm dependencies (bundled into the renderer or left in
 *   node_modules), the typings the editor bundles, Electron and Chromium, a
 *   vendored Gleam compiler with its libraries, and theme palettes.
 *
 * Why this exists:
 *   A hand-kept list goes stale with every dependency update. The npm part
 *   comes from the same pnpm report scripts/check-licenses.mjs checks; the
 *   rest from the files that ship and from docs/third-party/*.md, which
 *   record what is not an npm package.
 *
 * When to use:
 *   It runs on every build of the desktop app: the main build's plugin
 *   apps/desktop/build/third-party-notices.ts calls it. By hand only to look
 *   at the output.
 *
 * When not to use:
 *   It does not judge licenses; scripts/check-licenses.mjs does.
 *
 * Inputs:
 *   - `pnpm --filter <app>... licenses list --prod --json`: the app's
 *     production dependencies and those of the workspace packages it uses
 *     (or a saved report via --licenses-input)
 *   - each package's LICENSE/LICENCE/COPYING, NOTICE and third-party notice files
 *   - folders of packages bundled from outside the production dependencies (--bundled)
 *   - <app>/node_modules/electron (its package.json and LICENSE)
 *   - packages/engine-gleam/vendor/manifest.json and vendor/licences/
 *   - docs/third-party/gleam.md, themes.md, npm.md and fonts.md (their tables)
 *
 * Outputs:
 *   - The notices file given by --out, written atomically (a temporary file, then a rename)
 *   - JSON log lines on stdout/stderr and a final summary
 *   - Exit code 0 on success, 1 on any error
 *
 * Side effects:
 *   Writes the one output file; spawns pnpm unless --licenses-input is given.
 *
 * Safety:
 *   Reads only installed packages and repository files. Logs counts and
 *   paths, no secrets. A failed run leaves an earlier output as it was.
 *
 * Idempotency:
 *   Safe to rerun. Deterministic: the same install gives the same file byte
 *   for byte (sorted, no timestamps, no local paths). Platform packages
 *   differ by machine (@esbuild/darwin-arm64 on an arm64 Mac), as the
 *   packaged app does.
 *
 * Resume:
 *   Not applicable: a run takes well under a second.
 *
 * Environment:
 *   pnpm on PATH unless --licenses-input is given.
 *
 * Usage:
 *   node scripts/generate-third-party-notices.mjs --out /tmp/third-party-notices.json
 *   node scripts/generate-third-party-notices.mjs --app apps/desktop --out apps/desktop/out/third-party-notices.json --bundled apps/desktop/node_modules/@types/node
 *
 * Related:
 *   - scripts/check-licenses.mjs (the pnpm report it shares)
 *   - scripts/generate-third-party-notices.test.mjs
 *   - apps/desktop/build/third-party-notices.ts (runs it in the build)
 *   - apps/desktop/src/shared/about.ts (the file's shape, as the app reads it)
 *   - docs/third-party/
 *
 * Removal/deprecation:
 *   Keep for the life of the desktop app.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { readLicensesReport } from './check-licenses.mjs';

const SCRIPT_NAME = 'generate-third-party-notices.mjs';
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DEFAULT_APP = path.join(REPO_ROOT, 'apps', 'desktop');
const GLEAM_VENDOR = path.join(REPO_ROOT, 'packages', 'engine-gleam', 'vendor');
const THIRD_PARTY_DOCS = path.join(REPO_ROOT, 'docs', 'third-party');

const EXIT_OK = 0;
const EXIT_ERROR = 1;

// A package's own license files, then its notices: an Apache-2.0 NOTICE
// (§4(d)) and the third-party notices of code a package bundles from others
// (monaco-editor's, prettier's) must travel with it as well.
const LICENSE_FILE = /^(?:licen[cs]e|copying)/i;
const NOTICE_FILE = /^(?:notice|third[-_]?party[-_]?notices)/i;
// license.js and the like are code, not texts.
const NOT_A_TEXT = /\.(?:[cm]?[jt]s|json|map|html?)$/i;

/** The vendored licence files of Gleam's components: <package>-LICENCE or -LICENSE. */
const GLEAM_LICENCE_FILE = /^(.+)-LICEN[CS]E$/;
/** The licenses of the Rust crates compiled into the Gleam compiler, as the Gleam release publishes them. */
const GLEAM_CRATES_FILE = 'gleam-licences.html';
/** The crates that page leaves out (those of gleam's other builds), listed with their licenses by scripts/vendor-gleam.mjs. */
const GLEAM_OTHER_CRATES_FILE = 'gleam-crates-other-builds.txt';

/**
 * Names of the license files too big to show in the page, which the app opens
 * in the default app instead (LICENSE_FILES in apps/desktop/src/shared/about.ts).
 */
const CHROMIUM_LICENSES = 'chromium';
const GLEAM_CRATES_LICENSES = 'gleam-crates';

function createRunId(date = new Date()) {
  const stamp = date.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, '').replace('T', '-');
  return `${stamp}-${crypto.randomBytes(3).toString('hex')}`;
}

const runId = createRunId();

function log(level, event, data = {}) {
  const line = JSON.stringify({ ts: new Date().toISOString(), level, event, script: SCRIPT_NAME, run_id: runId, ...data });
  if (level === 'error' || level === 'warn') {
    console.error(line);
  } else {
    console.log(line);
  }
}

/** Plain code-unit order: the same on every machine, unlike a locale's. */
const compareText = (left, right) => (left < right ? -1 : left > right ? 1 : 0);

const normalizeText = (text) => text.replace(/^﻿/, '').replace(/\r\n?/g, '\n').trimEnd();

const withoutBackticks = (text) => text.replace(/`/g, '');

/**
 * A homepage or repository as an https URL, or null: the app opens only https
 * links. Takes npm's spellings: git+https://…, git://…, git@host:owner/repo,
 * github:owner/repo and owner/repo.
 */
export function httpsUrl(value) {
  if (typeof value !== 'string') return null;
  const url = value
    .trim()
    .replace(/^git\+/, '')
    .replace(/^git:\/\//, 'https://')
    .replace(/^(?:ssh:\/\/)?git@([^:/]+)[:/]/, 'https://$1/')
    .replace(/^(?:github:)?([\w.-]+\/[\w.-]+)$/, 'https://github.com/$1')
    .replace(/\.git(?=$|#)/, '');
  return url.startsWith('https://') && URL.canParse(url) ? url : null;
}

/** The license and notice files of a folder, whole, license files first. */
export function licenseTexts(directory) {
  const rank = (name) => (LICENSE_FILE.test(name) ? 0 : 1);
  return fs
    .readdirSync(directory)
    .filter((name) => (LICENSE_FILE.test(name) || NOTICE_FILE.test(name)) && !NOT_A_TEXT.test(name) && fs.statSync(path.join(directory, name)).isFile())
    .sort((left, right) => rank(left) - rank(right) || compareText(left, right))
    .map((name) => ({ file: name, text: normalizeText(fs.readFileSync(path.join(directory, name), 'utf8')) }));
}

/** The rows of the first table whose header starts with `firstColumn`, as cells (backticks kept). */
export function tableRows(markdown, firstColumn) {
  const cellsOf = (line) =>
    line.trimStart().startsWith('|')
      ? line
          .trim()
          .replace(/^\||\|$/g, '')
          .split('|')
          .map((cell) => cell.trim())
      : null;
  const lines = markdown.split(/\r?\n/);
  const header = lines.findIndex((line) => cellsOf(line)?.[0] === firstColumn);
  if (header === -1) throw new Error(`no table with a "${firstColumn}" column`);
  const rows = [];
  // The line after the header is its |---| separator.
  for (const line of lines.slice(header + 2)) {
    const cells = cellsOf(line);
    if (!cells) break;
    rows.push(cells);
  }
  return rows;
}

/**
 * What the docs add to npm packages: the attribution CC-BY asks for
 * (npm.md, "Attribution: …" in the Terms column) and the font a package
 * carries (fonts.md).
 */
function packageNotes(docs) {
  const notes = new Map();
  for (const [font, name] of tableRows(fs.readFileSync(path.join(docs, 'fonts.md'), 'utf8'), 'Font')) {
    notes.set(withoutBackticks(name), `The font ${font}.`);
  }
  for (const cells of tableRows(fs.readFileSync(path.join(docs, 'npm.md'), 'utf8'), 'Package')) {
    const attribution = /Attribution: "([^"]+)"/.exec(cells.at(-1) ?? '')?.[1];
    if (attribution) notes.set(withoutBackticks(cells[0] ?? ''), `${attribution}.`);
  }
  return notes;
}

/** An installed npm package's notice; `license` as pnpm normalized it, else package.json's own. */
export function packageNotice(directory, { license, notes = new Map() } = {}) {
  const manifest = JSON.parse(fs.readFileSync(path.join(directory, 'package.json'), 'utf8'));
  const declared = license ?? (typeof manifest.license === 'string' ? manifest.license : null);
  if (!declared) throw new Error(`no license in ${path.join(directory, 'package.json')}`);
  const repository = typeof manifest.repository === 'string' ? manifest.repository : manifest.repository?.url;
  return {
    name: manifest.name,
    version: manifest.version,
    license: declared,
    homepage: httpsUrl(manifest.homepage) ?? httpsUrl(repository),
    note: notes.get(manifest.name) ?? null,
    texts: licenseTexts(directory),
    file: null,
  };
}

const byNameAndVersion = (left, right) => compareText(left.name.toLowerCase(), right.name.toLowerCase()) || compareText(left.version ?? '', right.version ?? '');

/** The production dependencies, one notice per installed version, and the packages bundled from outside them. */
function npmNotices(dependencies, bundled, notes) {
  const notices = new Map();
  const add = (notice) => {
    const key = `${notice.name}@${notice.version}`;
    if (!notices.has(key)) notices.set(key, notice);
  };
  // Each path is the folder of one installed version; package.json says which.
  for (const pkg of dependencies) for (const directory of pkg.paths) add(packageNotice(directory, { license: pkg.license, notes }));
  for (const directory of bundled) add(packageNotice(directory, { notes }));
  return [...notices.values()].sort(byNameAndVersion);
}

/** Electron's own license, and Chromium's file, which ships beside the app as it is (electron-builder.yml). */
function runtimeNotices(electron) {
  return [
    packageNotice(electron),
    {
      name: 'Chromium',
      version: null,
      license: 'BSD-3-Clause and others',
      homepage: 'https://www.chromium.org',
      note: 'The browser engine inside Electron. Its license and those of the code it includes are in LICENSES.chromium.html, which ships with the app.',
      texts: [],
      file: CHROMIUM_LICENSES,
    },
  ];
}

/** A Gleam package's version: the compiler's from the manifest, a Hex package's from its tarball's name. */
function gleamVersion(manifest, name) {
  if (name === 'gleam') return manifest.gleam;
  const tarball = new RegExp(`/${name}-(\\d[^/]*)\\.tar$`);
  for (const { url } of Object.values(manifest.downloads)) {
    const version = tarball.exec(url)?.[1];
    if (version) return version;
  }
  throw new Error(`no version of ${name} in the Gleam manifest`);
}

/**
 * One notice per licence file of the vendored Gleam set, in the words of
 * docs/third-party/gleam.md: its table says what each file covers and under
 * which license. A file the table does not list fails the build.
 */
function gleamNotices(vendor, docs) {
  const manifest = JSON.parse(fs.readFileSync(path.join(vendor, 'manifest.json'), 'utf8'));
  const markdown = fs.readFileSync(path.join(docs, 'gleam.md'), 'utf8');
  const rowsByFile = new Map();
  for (const [what = '', , , license = '', file = ''] of tableRows(markdown, 'What')) {
    const licenceFile = /`([^`]+)`/.exec(file)?.[1];
    if (!licenceFile) continue;
    const row = { what: withoutBackticks(what), license: /^[\w.+-]+/.exec(license)?.[0] ?? license };
    rowsByFile.set(licenceFile, [...(rowsByFile.get(licenceFile) ?? []), row]);
  }
  const licences = path.join(vendor, 'licences');
  return fs
    .readdirSync(licences)
    .sort(compareText)
    .filter((file) => file !== GLEAM_OTHER_CRATES_FILE)
    .map((file) => {
      const rows = rowsByFile.get(file);
      if (!rows) throw new Error(`${file} of the Gleam vendor folder has no row in docs/third-party/gleam.md`);
      if (file === GLEAM_CRATES_FILE) {
        const crates = tableRows(markdown, 'License').map(([license, names = '']) => `${license}: ${withoutBackticks(names)}`);
        return {
          name: 'Rust crates of the Gleam compiler',
          version: manifest.gleam,
          license: 'various',
          homepage: 'https://github.com/gleam-lang/gleam',
          note: `Compiled into the Gleam compiler. ${crates.join('; ')}.`,
          texts: [{ file: GLEAM_OTHER_CRATES_FILE, text: normalizeText(fs.readFileSync(path.join(licences, GLEAM_OTHER_CRATES_FILE), 'utf8')) }],
          file: GLEAM_CRATES_LICENSES,
        };
      }
      const name = GLEAM_LICENCE_FILE.exec(file)?.[1];
      if (!name) throw new Error(`cannot tell the package of ${file} in the Gleam vendor folder`);
      const licenses = new Set(rows.map((row) => row.license));
      if (licenses.size !== 1) throw new Error(`docs/third-party/gleam.md gives ${file} more than one license`);
      // What the file covers, where the table says more than the package's name.
      const covers = rows.map((row) => row.what).filter((what) => what !== name);
      return {
        name,
        version: gleamVersion(manifest, name),
        license: rows[0].license,
        homepage: name === 'gleam' ? 'https://gleam.run' : `https://hex.pm/packages/${name}`,
        note: covers.length > 0 ? covers.join('; ') : null,
        texts: [{ file, text: normalizeText(fs.readFileSync(path.join(licences, file), 'utf8')) }],
        file: null,
      };
    });
}

/** The themes whose palettes the app takes, from docs/third-party/themes.md: no code of theirs ships, only colours. */
function themeNotices(docs) {
  return tableRows(fs.readFileSync(path.join(docs, 'themes.md'), 'utf8'), 'Theme').map(([theme = '', source = '', license = '']) => {
    const site = /(?:[a-z0-9-]+\.)+[a-z]{2,}(?:\/[\w./-]*)?/i.exec(source)?.[0];
    return {
      name: theme,
      version: null,
      license,
      homepage: site ? httpsUrl(`https://${site.replace(/\/+$/, '')}`) : null,
      note: `Palette from ${source}.`,
      texts: [],
      file: null,
    };
  });
}

/**
 * The notices of everything the app ships from others, in groups.
 *
 * @param {object} sources
 * @param {Array<{ name: string, versions: string[], paths: string[], license: string }>} sources.dependencies
 *   The production dependencies as readLicensesReport (check-licenses.mjs) reads them from pnpm.
 * @param {string[]} [sources.bundled] Folders of packages bundled from outside them (the editor's typings).
 * @param {string} sources.electron The app's node_modules/electron.
 * @param {string} [sources.gleamVendor] packages/engine-gleam/vendor.
 * @param {string} [sources.docs] docs/third-party.
 */
export function thirdPartyNotices({ dependencies, bundled = [], electron, gleamVendor = GLEAM_VENDOR, docs = THIRD_PARTY_DOCS }) {
  return {
    groups: [
      { title: 'Electron and Chromium', notices: runtimeNotices(electron) },
      { title: 'npm packages', notices: npmNotices(dependencies, bundled, packageNotes(docs)) },
      { title: 'Gleam', notices: gleamNotices(gleamVendor, docs) },
      { title: 'Theme colours', notices: themeNotices(docs) },
    ],
  };
}

function parseArgs(argv) {
  const options = { app: DEFAULT_APP, out: null, bundled: [], licensesInput: null };
  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index];
    const value = argv[index + 1];
    if (value === undefined) throw new Error(`missing value for ${flag}`);
    if (flag === '--app') options.app = path.resolve(value);
    else if (flag === '--out') options.out = path.resolve(value);
    else if (flag === '--bundled') options.bundled.push(path.resolve(value));
    else if (flag === '--licenses-input') options.licensesInput = path.resolve(value);
    else throw new Error(`unknown argument: ${flag}`);
    index += 1;
  }
  if (!options.out) throw new Error('--out is required');
  return options;
}

/** Writes beside the target first, so an interrupted run never leaves half a file where the app reads it. */
function writeAtomically(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temporary = `${file}.${process.pid}.tmp`;
  try {
    fs.writeFileSync(temporary, text);
    fs.renameSync(temporary, file);
  } finally {
    fs.rmSync(temporary, { force: true });
  }
}

function main() {
  const startedAt = new Date();
  const options = parseArgs(process.argv.slice(2));
  log('info', 'script_started', { cwd: process.cwd(), app: options.app, out: options.out, bundled: options.bundled, licenses_input: options.licensesInput });

  const { name } = JSON.parse(fs.readFileSync(path.join(options.app, 'package.json'), 'utf8'));
  // The app and the workspace packages it depends on: what electron-vite bundles and electron-builder packs.
  const dependencies = readLicensesReport('prod', options.licensesInput, { filter: `${name}...` });
  log('info', 'dependencies_loaded', { filter: `${name}...`, packages: dependencies.length });

  const notices = thirdPartyNotices({ dependencies, bundled: options.bundled, electron: path.join(options.app, 'node_modules', 'electron') });
  const text = `${JSON.stringify(notices)}\n`;
  writeAtomically(options.out, text);
  log('info', 'file_written', { path: options.out, bytes: Buffer.byteLength(text) });

  const finishedAt = new Date();
  log('info', 'script_finished', {
    status: 'completed',
    started_at: startedAt.toISOString(),
    finished_at: finishedAt.toISOString(),
    duration_ms: finishedAt - startedAt,
    groups: Object.fromEntries(notices.groups.map((group) => [group.title, group.notices.length])),
    without_texts: notices.groups.flatMap((group) => group.notices).filter((notice) => notice.texts.length === 0 && notice.file === null).length,
    out: options.out,
  });
  return EXIT_OK;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    process.exitCode = main();
  } catch (error) {
    log('error', 'script_failed', { message: error.message });
    process.exitCode = EXIT_ERROR;
  }
}
