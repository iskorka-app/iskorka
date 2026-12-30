import { FuseState, FuseV1Options, getCurrentFuseWire } from '@electron/fuses';
import { downloadArtifact } from '@electron/get';
import { expect, test } from '@playwright/test';
import extract from 'extract-zip';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { readdir } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { startLocalRegistry } from '@iskorka/engine-js/testing/local-registry';
import type { LocalRegistry } from '@iskorka/engine-js/testing/local-registry';

import { launchApp } from './app.ts';
import type { LaunchedApp } from './app.ts';
import { BUILD_TIMEOUT_MS, elixirInstalled, outputLine, seedProfile } from './elixir.ts';
import { installReact } from './react-store.ts';

// The packaged app: what packaging can break. Native bindings and esbuild
// run from outside the archive, workers and utility processes from inside
// it, the BEAM runner is built from the resources.
// Runs only against a packaged app: `pnpm test:packaged` packages one first on
// macOS; the release workflow runs it on every platform it builds.
const EXECUTABLE = process.env.ISKORKA_PACKAGED_APP;
/** The icon electron-builder puts in the bundle (electron-builder.yml, mac.icon). */
const APP_ICON = fileURLToPath(new URL('../resources/icon.icns', import.meta.url));
const IS_MAC = process.platform === 'darwin';
/** The app around the executable: <name>.app/Contents/MacOS/<name> on macOS, its folder elsewhere. */
const BUNDLE = EXECUTABLE ? (IS_MAC ? path.resolve(EXECUTABLE, '..', '..', '..') : path.dirname(EXECUTABLE)) : '';
/** Where electron-builder puts the app's resources (extraResources). */
const RESOURCES = IS_MAC ? path.join(BUNDLE, 'Contents', 'Resources') : path.join(BUNDLE, 'resources');

let launched: LaunchedApp | undefined;
let registry: LocalRegistry | undefined;
let root: string | undefined;

test.beforeEach(() => {
  test.skip(!EXECUTABLE, 'no packaged app: run `pnpm test:packaged`');
});

test.afterEach(async () => {
  await launched?.close();
  launched = undefined;
  await registry?.close();
  registry = undefined;
  if (root) rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  root = undefined;
});

async function launchPackaged(code: string, environment?: string, extraEnv?: Record<string, string>): Promise<LaunchedApp> {
  const seeded = seedProfile(code, environment ? { environment } : {});
  root = seeded.root;
  launched = await launchApp({ userDataDirectory: seeded.profile, executablePath: EXECUTABLE, ...(extraEnv ? { extraEnv } : {}) });
  return launched;
}

/** Files of the bundle changed after `since`: a packaged app must not write into itself. */
async function changedSince(since: number): Promise<string[]> {
  const entries = await readdir(BUNDLE, { recursive: true, withFileTypes: true });
  return entries
    .filter((entry) => entry.isFile())
    .map((entry) => path.join(entry.parentPath, entry.name))
    .filter((file) => statSync(file).mtimeMs > since);
}

test('should carry the licenses of Electron and Chromium', () => {
  expect(existsSync(path.join(RESOURCES, 'LICENSE.electron.txt'))).toBe(true);
  expect(existsSync(path.join(RESOURCES, 'LICENSES.chromium.html'))).toBe(true);
});

// The build writes the notices of Settings → About into out/, which is
// packed into the archive; main reads them from there.
test('should carry the third-party notices with the license texts of bundled packages', async () => {
  launched = await launchApp({ executablePath: EXECUTABLE });
  // The page is `page`: inside evaluate, `window` is the app's own window.
  const { window: page, errors } = launched;
  const { groups } = await page.evaluate(() => window.iskorka.thirdPartyNotices());
  const notices = groups.flatMap((group) => group.notices);
  // Bundled into the renderer: the packed node_modules does not have it, so its license travels only here.
  const monaco = notices.find((notice) => notice.name === 'monaco-editor');
  expect(monaco?.texts.map((text) => text.file)).toContain('LICENSE');
  expect(monaco?.texts[0]?.text).toContain('Copyright (c) 2016 - present Microsoft Corporation');
  expect(notices.find((notice) => notice.name === 'electron')?.texts[0]?.text).toContain('Copyright (c) Electron contributors');
  expect(notices.find((notice) => notice.name === 'Chromium')?.file).toBe('chromium');
  expect(errors).toEqual([]);
});

test("should show the brand's icon, not Electron's", () => {
  test.skip(!IS_MAC, 'the icon of a macOS bundle');
  const plist = path.join(BUNDLE, 'Contents', 'Info.plist');
  const iconFile = execFileSync('plutil', ['-extract', 'CFBundleIconFile', 'raw', plist], { encoding: 'utf8' }).trim();
  const shipped = readFileSync(path.join(RESOURCES, iconFile.endsWith('.icns') ? iconFile : `${iconFile}.icns`));
  expect(shipped.equals(readFileSync(APP_ICON))).toBe(true);
});

// The compiler reads the stdlib's cache without checking it against the
// sources: the bundle must carry the vendored set as is.
test('should carry the vendored Gleam compiler and stdlib byte for byte', () => {
  const vendor = path.join(RESOURCES, 'gleam');
  const manifest: { files: Record<string, string> } = JSON.parse(readFileSync(path.join(vendor, 'manifest.json'), 'utf8'));
  const changed = Object.entries(manifest.files).filter(([file, sha256]) => createHash('sha256').update(readFileSync(path.join(vendor, file))).digest('hex') !== sha256);
  expect(Object.keys(manifest.files).length).toBeGreaterThan(50);
  expect(changed).toEqual([]);
});

// The native gleam that builds Hex packages, of the version whose cache the vendored compiler reads.
test("should carry a native gleam that runs, of the vendored compiler's version", () => {
  const { gleam: version }: { gleam: string } = JSON.parse(readFileSync(path.join(RESOURCES, 'gleam', 'manifest.json'), 'utf8'));
  const gleam = path.join(RESOURCES, 'gleam-bin', process.platform === 'win32' ? 'gleam.exe' : 'gleam');
  expect(execFileSync(gleam, ['--version'], { encoding: 'utf8' }).trim()).toBe(`gleam ${version}`);
});

// The formatter is that gleam and the script parser of the resources.
test('should format a Gleam script with the gleam it carries', async () => {
  const { window: page, errors } = await launchPackaged('let a=1', 'gleam-js');
  const formatted = await page.evaluate(() => window.iskorka.formatGleam('let a=1 //?\nfn f(){a}'));
  expect(formatted).toEqual({ ok: true, code: 'let a = 1 //?\n\nfn f() {\n  a\n}\n' });
  expect(errors).toEqual([]);
});

// The language server is that gleam too, and its project is made of the vendored sources.
test('should complete names in a Gleam tab with the gleam it carries', async () => {
  const { window: page, errors } = await launchPackaged('import gleam/list\n', 'gleam-js');
  const labels = await page.evaluate(async () => {
    const completions = await window.iskorka.completeGleam({ draftId: 'any', source: 'import gleam/list\nlist.', position: { line: 1, character: 5 }, target: 'javascript' });
    return completions.map(({ label }) => label);
  });
  expect(labels).toContain('list.map');
  expect(errors).toEqual([]);
});

// The sources are read from the server's project in the profile.
test('should find the definition of a stdlib function with the gleam it carries', async () => {
  const { window: page, errors } = await launchPackaged('import gleam/list\n', 'gleam-js');
  const definition = await page.evaluate(() =>
    window.iskorka.gleamDefinition({ draftId: 'any', source: 'import gleam/list\nlist.map([1], fn(x) { x })', position: { line: 1, character: 6 }, target: 'javascript' }),
  );
  expect(definition?.source).toMatchObject({ package: 'gleam_stdlib', module: 'gleam/list' });
  expect(definition?.source?.text.split('\n')[definition.range.start.line]).toMatch(/^pub fn map\(/);
  expect(errors).toEqual([]);
});

// The one test where an install from hex.pm reaches a value in a tab: the
// gleam the app carries adds the package to the profile's store, builds it,
// and the tab runs again with it.
test('should install a Gleam package from Hex with the gleam it carries and run it in a tab', async () => {
  const { window: page, errors } = await launchPackaged('import gleam/json\njson.to_string(json.object([#("a", json.int(1))]))', 'gleam-js');
  await expect(outputLine(page, 1).getByTestId('line-error')).toContainText('likely gleam_json', { timeout: 30_000 });

  const installed = await page.evaluate(() => window.iskorka.installGleamPackages(['gleam_json']));

  expect(installed).toMatchObject({ ok: true, installed: [{ name: 'gleam_json' }] });
  // A String as Gleam writes it: quoted, its quotes escaped.
  await expect(outputLine(page, 2)).toHaveText('"{\\"a\\":1}"', { timeout: 30_000 });
  expect(errors).toEqual([]);
});

// Ad hoc, but the whole bundle: a downloaded copy is then "not verified" for
// Gatekeeper and opens from System Settings, instead of being "damaged".
test('should be signed ad hoc as a whole bundle', () => {
  test.skip(!IS_MAC, 'macOS signatures only');
  expect(() => execFileSync('codesign', ['--verify', '--deep', '--strict', BUNDLE], { stdio: 'pipe' })).not.toThrow();
  // codesign prints what it displays to stderr.
  const shown = spawnSync('codesign', ['--display', '--verbose=2', BUNDLE], { encoding: 'utf8' }).stderr;
  expect(shown).toContain('Signature=adhoc');
  expect(shown).toMatch(/Sealed Resources version=2/);
});

// The fuses of electron-builder.yml. This build keeps the inspector on for
// Playwright (package.json, test:packaged); a release build has it off too.
test('should run only its own checked archive, never as plain Node', async () => {
  if (!EXECUTABLE) throw new Error('no packaged app');
  const wire = await getCurrentFuseWire(IS_MAC ? BUNDLE : EXECUTABLE);
  expect(wire[FuseV1Options.RunAsNode]).toBe(FuseState.DISABLE);
  expect(wire[FuseV1Options.EnableNodeOptionsEnvironmentVariable]).toBe(FuseState.DISABLE);
  expect(wire[FuseV1Options.EnableEmbeddedAsarIntegrityValidation]).toBe(FuseState.ENABLE);
  expect(wire[FuseV1Options.OnlyLoadAppFromAsar]).toBe(FuseState.ENABLE);
  expect(wire[FuseV1Options.GrantFileProtocolExtraPrivileges]).toBe(FuseState.DISABLE);
  // The hash the archive is checked against travels in the bundle (on
  // Windows in the executable's resources, on Linux Electron has no check).
  if (IS_MAC) expect(readFileSync(path.join(BUNDLE, 'Contents', 'Info.plist'), 'utf8')).toContain('ElectronAsarIntegrity');
});

test('should run a Node draft with its values', async () => {
  const { window, errors } = await launchPackaged(
    "const doubled = [1, 2, 3].map((n) => n * 2)\ndoubled\nconst total: number = doubled.reduce((a, b) => a + b) //?\ntypeof process.env.ESBUILD_BINARY_PATH",
  );
  await expect(outputLine(window, 2)).toHaveText('[2, 4, 6]');
  await expect(outputLine(window, 3)).toHaveText('12');
  // The engine host's own esbuild setting stays out of the tab: an esbuild the tab installs would take it.
  await expect(outputLine(window, 4)).toHaveText('undefined');
  expect(errors).toEqual([]);
});

// The compiler, its worker and the stdlib come from the resources' gleam/, read only.
test('should run a Gleam draft with the compiler it carries', async () => {
  const before = Date.now();
  const { window, errors } = await launchPackaged('import gleam/int\nlet x = int.add(20, 1)\nx * 2', 'gleam-js');
  await expect(outputLine(window, 3)).toHaveText('42', { timeout: 30_000 });
  expect(await changedSince(before)).toEqual([]);
  expect(errors).toEqual([]);
});

test('should bundle a package of the store for a Browser draft', async () => {
  const seeded = seedProfile("import { useState } from 'react'\ntypeof useState", { environment: 'browser' });
  root = seeded.root;
  installReact(seeded.profile);
  launched = await launchApp({ userDataDirectory: seeded.profile, executablePath: EXECUTABLE });
  const { window, errors } = launched;
  await expect(outputLine(window, 2)).toHaveText('function', { timeout: 30_000 });
  expect(errors).toEqual([]);
});

// build/after-pack.mjs: the app ships Electron's ffmpeg without proprietary
// codecs. Not checked through the page: canPlayType answers from Chromium's
// build flags, and macOS decodes H.264 itself. Not byte for byte either: the
// bundle's signature rewrites the library. Electron's own ffmpeg is nearly
// twice the size of the open-codecs one (2.3 against 1.3 MB in 45.4.1).
test('should carry the ffmpeg without proprietary codecs', async () => {
  test.skip(!IS_MAC, 'the bundle layout of macOS');
  const library = path.join('Contents', 'Frameworks', 'Electron Framework.framework', 'Versions', 'A', 'Libraries', 'libffmpeg.dylib');
  const electronDist = fileURLToPath(new URL('../node_modules/electron/dist/Electron.app', import.meta.url));
  const { version } = JSON.parse(readFileSync(fileURLToPath(new URL('../node_modules/electron/package.json', import.meta.url)), 'utf8'));
  // Cached by the build that ran the hook: no download here.
  const zip = await downloadArtifact({ version, artifactName: 'ffmpeg', platform: 'darwin', arch: process.arch });
  root = mkdtempSync(path.join(os.tmpdir(), 'iskorka-ffmpeg-'));
  await extract(zip, { dir: root });
  const shipped = statSync(path.join(BUNDLE, library)).size;
  const openCodecs = statSync(path.join(root, 'libffmpeg.dylib')).size;
  const stock = statSync(path.join(electronDist, library)).size;
  expect(Math.abs(shipped - openCodecs)).toBeLessThan(64 * 1024);
  expect(stock - shipped).toBeGreaterThan(512 * 1024);
});

// The page is `page`: inside evaluate, `window` is the app's own window.
test('should install a package and run a draft with it', async () => {
  registry = await startLocalRegistry([
    { name: 'left-pad-lite', version: '1.0.0', manifest: { main: 'index.js' }, files: { 'index.js': "module.exports = (text, width) => text.padStart(width, '.');\n" } },
  ]);
  const seeded = seedProfile("import pad from 'left-pad-lite'\npad('7', 3)");
  root = seeded.root;
  launched = await launchApp({ userDataDirectory: seeded.profile, executablePath: EXECUTABLE, npmrc: `registry=${registry.url}\n` });
  const { window: page, errors } = launched;
  await page.evaluate(() => window.iskorka.installPackages(['left-pad-lite']));
  // The package came after the first run: a keystroke runs the draft again.
  await page.getByTestId('code-editor').locator('.view-lines').click();
  await page.keyboard.press('ControlOrMeta+End');
  await page.keyboard.type(' ');
  await expect(outputLine(page, 2)).toHaveText('..7', { timeout: 30_000 });
  expect(errors).toEqual([]);
});

test('should build the BEAM runner from its resources and leave the bundle as it was', async () => {
  test.skip(!elixirInstalled(), 'Elixir is not installed here');
  // A cache of its own: the runner is compiled from the bundle's sources, not taken from an earlier build.
  const cache = mkdtempSync(path.join(os.tmpdir(), 'iskorka-packaged-runner-'));
  const marker = path.join(cache, 'started');
  writeFileSync(marker, '');
  const startedAt = statSync(marker).mtimeMs;
  try {
    const { window, errors } = await launchPackaged('Enum.map([1, 2, 3], &(&1 * 2))', 'beam', { ISKORKA_BEAM_RUNNER_CACHE: cache });
    await expect(outputLine(window, 1)).toHaveText('[2, 4, 6]', { timeout: BUILD_TIMEOUT_MS });
    expect(errors).toEqual([]);
    expect(await changedSince(startedAt)).toEqual([]);
  } finally {
    await launched?.close();
    launched = undefined;
    rmSync(cache, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  }
});

// Gleam's libraries are built into the runner from the resources' gleam/erlang/erl.
test('should run a Gleam draft on the BEAM with the libraries built from its resources', async () => {
  test.skip(!elixirInstalled(), 'Elixir is not installed here');
  const cache = mkdtempSync(path.join(os.tmpdir(), 'iskorka-packaged-gleam-runner-'));
  const marker = path.join(cache, 'started');
  writeFileSync(marker, '');
  const startedAt = statSync(marker).mtimeMs;
  try {
    const code = 'import gleam/erlang/process\nimport gleam/list\nlet subject = process.new_subject()\nprocess.send(subject, list.map([1, 2, 3], fn(x) { x * 2 }))\nprocess.receive(subject, 1000)';
    const { window, errors } = await launchPackaged(code, 'gleam-beam', { ISKORKA_BEAM_RUNNER_CACHE: cache });
    await expect(outputLine(window, 5)).toHaveText('Ok([2, 4, 6])', { timeout: BUILD_TIMEOUT_MS });
    expect(errors).toEqual([]);
    expect(await changedSince(startedAt)).toEqual([]);
  } finally {
    await launched?.close();
    launched = undefined;
    rmSync(cache, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  }
});

// Hex and the package come from hex.pm into the profile; the runner VM finds
// git, make and Elixir on the toolchain's PATH, not the Finder's.
test('should install a Hex package with Mix.install into the profile, the bundle as it was', async () => {
  test.skip(!elixirInstalled(), 'Elixir is not installed here');
  test.setTimeout(BUILD_TIMEOUT_MS + 120_000);
  const startedAt = Date.now();
  const { window, errors, userDataDirectory } = await launchPackaged('Mix.install([{:jason, "~> 1.4"}])\nJason.encode!(%{a: 1})', 'beam');
  await expect(outputLine(window, 2)).toHaveText(`"{\\"a\\":1}"`, { timeout: BUILD_TIMEOUT_MS + 90_000 });
  expect(errors).toEqual([]);
  expect(existsSync(path.join(userDataDirectory, 'elixir-packages', 'mix-home', 'archives'))).toBe(true);
  expect(await changedSince(startedAt)).toEqual([]);
});

// Electron's own error dialog would be the packaged app's: main's errors go
// to the log in the profile and to a line in the window instead.
test('should show an error of main as a line in the window and log it, with no dialog', async () => {
  launched = await launchApp({ executablePath: EXECUTABLE });
  const { app, window, errors, userDataDirectory } = launched;
  await app.evaluate(({ dialog }) => {
    const shown: string[] = [];
    (globalThis as { shownErrorBoxes?: string[] }).shownErrorBoxes = shown;
    dialog.showErrorBox = (title, content) => shown.push(`${title}: ${content}`);
    setTimeout(() => {
      throw new Error('thrown in the packaged main by a test');
    });
  });
  await expect(window.getByTestId('main-error-notice')).toContainText('Something went wrong inside Iskorka: thrown in the packaged main by a test');
  expect(readFileSync(path.join(userDataDirectory, 'logs', 'main.log'), 'utf8')).toContain('Error: thrown in the packaged main by a test');
  expect(await app.evaluate(() => (globalThis as { shownErrorBoxes?: string[] }).shownErrorBoxes)).toEqual([]);
  errors.length = 0;
});

// A packaged app loads main without Electron's default app: an error while
// main's modules load must still reach main's own handler, and its window.
test('should open its own window when main fails while it loads', async () => {
  launched = await launchApp({ executablePath: EXECUTABLE, extraEnv: { ISKORKA_TEST_FAIL_STARTUP: 'load' } });
  const { app, window, userDataDirectory, errors } = launched;
  await expect(window.getByRole('heading')).toHaveText('Iskorka could not start');
  await expect(window.getByTestId('startup-failure-details')).toContainText('startup failed on purpose at load');
  expect(readFileSync(path.join(userDataDirectory, 'logs', 'main.log'), 'utf8')).toContain('Error: startup failed on purpose at load');
  const exited = new Promise<number | null>((resolve) => app.process().once('exit', resolve));
  await window.getByRole('button', { name: 'Quit' }).click();
  expect(await exited).toBe(0);
  errors.length = 0;
  // The app is gone, so close() has nothing to close: only its throwaway profile is left to remove.
  launched = undefined;
  rmSync(userDataDirectory, { recursive: true, force: true });
});
