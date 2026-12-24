import { expect, test } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { writeStdlibPackage } from '../../../packages/engine-gleam/test/helpers/stdlib-package.ts';
import { launchApp } from './app.ts';
import type { LaunchedApp } from './app.ts';
import { BUILD_TIMEOUT_MS, elixirInstalled, outputLine, seedProfile } from './elixir.ts';

// Hex packages in a Gleam tab, from the package store in the profile, which
// the app's native gleam builds. Nothing reaches hex.pm: the store's packages
// are path dependencies, the panel searches a Hex API on 127.0.0.1, and its
// install takes the fixture from its folder (ISKORKA_GLEAM_LOCAL_PACKAGES).

const REPOSITORY = fileURLToPath(new URL('../../../', import.meta.url));
const ENGINE_GLEAM = path.join(REPOSITORY, 'packages', 'engine-gleam');
const GLEAM = path.join(ENGINE_GLEAM, 'native', `${process.platform}-${process.arch}`, process.platform === 'win32' ? 'gleam.exe' : 'gleam');

let launched: LaunchedApp | undefined;
let root: string | undefined;
let hexApi: http.Server | undefined;

test.afterEach(async () => {
  await launched?.close();
  launched = undefined;
  hexApi?.close();
  hexApi = undefined;
  if (root) rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  root = undefined;
});

/**
 * The profile's package store on the vendored stdlib's sources as
 * gleam_stdlib, and fixture `points` beside it; with `withPoints`, the store
 * has points and is built for JavaScript. Returns points' folder.
 */
function seedStore(profile: string, withPoints: boolean): string {
  const store = path.join(profile, 'gleam-packages');
  const fixtures = path.join(path.dirname(profile), 'fixtures');
  cpSync(path.join(ENGINE_GLEAM, 'test', 'fixtures', 'packages', 'points'), path.join(fixtures, 'points'), { recursive: true });
  writeStdlibPackage(path.join(fixtures, 'gleam_stdlib'));
  mkdirSync(path.join(store, 'src'), { recursive: true });
  const points = withPoints ? 'points = { path = "../../fixtures/points" }\n' : '';
  writeFileSync(path.join(store, 'gleam.toml'), `name = "iskorka_packages"\nversion = "1.0.0"\n\n[dependencies]\n${points}gleam_stdlib = { path = "../../fixtures/gleam_stdlib" }\n`);
  if (withPoints) execFileSync(GLEAM, ['build', '--target', 'javascript'], { cwd: store, stdio: 'pipe' });
  return path.join(fixtures, 'points');
}

/** Hex's API as the panel asks it, knowing one package: points. */
async function startHexApi(): Promise<string> {
  const points = { name: 'points', latest_stable_version: '1.0.0', latest_version: '1.0.0', meta: { description: 'Points and maybe-doubled numbers' } };
  hexApi = http.createServer((request, response) => {
    const url = new URL(request.url ?? '/', 'http://127.0.0.1');
    const body = url.pathname === '/packages' ? [points] : url.pathname === '/packages/points' ? { ...points, releases: [{ version: '1.0.0' }] } : undefined;
    response.writeHead(body === undefined ? 404 : 200, { 'content-type': 'application/json' });
    response.end(JSON.stringify(body ?? { message: 'Page not found' }));
  });
  await new Promise<void>((resolve) => hexApi?.listen(0, '127.0.0.1', resolve));
  return `http://127.0.0.1:${(hexApi.address() as AddressInfo).port}`;
}

const MISSING_POINTS = 'Hint: Install its package in the Packages panel: likely points.';

test('should find a Gleam package on Hex in the panel of a Gleam tab, install it and remove it, the tab following each change', async ({}, testInfo) => {
  const seeded = seedProfile('import points\nimport gleam/option\noption.unwrap(points.maybe_double(21), 0)', { environment: 'gleam-js' });
  root = seeded.root;
  const folder = seedStore(seeded.profile, false);
  const api = await startHexApi();
  launched = await launchApp({ userDataDirectory: seeded.profile, extraEnv: { ISKORKA_HEX_API: api, ISKORKA_GLEAM_LOCAL_PACKAGES: JSON.stringify({ points: folder }) } });
  const { window: page, errors } = launched;
  await expect(outputLine(page, 1).getByTestId('line-error')).toContainText(MISSING_POINTS, { timeout: 15_000 });

  await page.getByTestId('activity-packages').click();
  const search = page.getByTestId('packages-search');
  await expect(search).toHaveAttribute('placeholder', 'Search Hex');
  await search.fill('points');
  const found = page.getByTestId('package-result').filter({ hasText: 'Points and maybe-doubled numbers' });
  await expect(found).toContainText('1.0.0');
  // Enter in the search box searches; only a button installs.
  await search.press('Enter');
  await expect(page.getByTestId('packages-status')).toHaveCount(0);
  await expect(page.getByTestId('packages-panel')).not.toContainText('Enter installs');
  await found.getByTestId('package-install').click();

  await expect(page.getByTestId('package-installed')).toHaveAttribute('data-name', 'points', { timeout: 30_000 });
  await expect(outputLine(page, 3)).toHaveText('42', { timeout: 15_000 });
  await testInfo.attach('installed', { body: await page.screenshot(), contentType: 'image/png' });

  await page.getByTestId('package-installed').getByTestId('package-remove').click();
  await expect(page.getByTestId('package-installed')).toHaveCount(0, { timeout: 30_000 });
  await expect(outputLine(page, 1).getByTestId('line-error')).toContainText(MISSING_POINTS, { timeout: 15_000 });
  expect(errors).toEqual([]);
});

test('should run a package of the store in a Gleam tab, and run the tab again once the package is gone', async () => {
  const seeded = seedProfile('import points\nimport gleam/option\noption.unwrap(points.maybe_double(21), 0)', { environment: 'gleam-js' });
  root = seeded.root;
  seedStore(seeded.profile, true);
  launched = await launchApp({ userDataDirectory: seeded.profile });
  const { window: page, errors } = launched;
  await expect(outputLine(page, 3)).toHaveText('42', { timeout: 15_000 });

  const removed = await page.evaluate(() => window.iskorka.removeGleamPackages(['points']));

  // gleam_stdlib comes with the app: it is not among what the user installed.
  expect(removed).toEqual({ ok: true, installed: [] });
  await expect(outputLine(page, 1).getByTestId('line-error')).toContainText('Unknown module', { timeout: 15_000 });
  expect(errors).toEqual([]);
});

// The editor reads the packages from a copy of its own, made again after each change.
test("should complete an installed package's functions, and no longer once it is removed", async () => {
  const seeded = seedProfile('import points\n', { environment: 'gleam-js' });
  root = seeded.root;
  const folder = seedStore(seeded.profile, false);
  launched = await launchApp({ userDataDirectory: seeded.profile, extraEnv: { ISKORKA_GLEAM_LOCAL_PACKAGES: JSON.stringify({ points: folder }) } });
  const { window: page, errors } = launched;
  const names = (): Promise<string[]> =>
    page.evaluate(async () => {
      const completions = await window.iskorka.completeGleam({ draftId: 'other', source: 'import points\npoints.', position: { line: 1, character: 7 }, target: 'javascript' });
      return completions.map(({ label }) => label);
    });
  await expect(outputLine(page, 1).getByTestId('line-error')).toContainText(MISSING_POINTS, { timeout: 15_000 });
  expect(await names()).toEqual([]);

  expect(await page.evaluate(() => window.iskorka.installGleamPackages(['points']))).toMatchObject({ ok: true });
  await page.getByTestId('code-editor').locator('.view-lines').click();
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+ArrowDown' : 'Control+End');
  await page.keyboard.type('points.');
  const offered = page.locator('.suggest-widget .monaco-list-row').filter({ hasText: 'points.maybe_double' });
  await expect(offered.first()).toBeVisible({ timeout: 15_000 });

  expect(await page.evaluate(() => window.iskorka.removeGleamPackages(['points']))).toMatchObject({ ok: true });
  expect(await names()).toEqual([]);
  expect(errors).toEqual([]);
});

// Quitting during a build leaves a package half compiled; the next launch builds it again.
test('should build the packages again on launch when the last build did not finish', async () => {
  const seeded = seedProfile('import points\nimport gleam/option\noption.unwrap(points.maybe_double(21), 0)', { environment: 'gleam-js' });
  root = seeded.root;
  seedStore(seeded.profile, true);
  rmSync(path.join(seeded.profile, 'gleam-packages', 'build', 'dev', 'javascript', 'points'), { recursive: true });
  launched = await launchApp({ userDataDirectory: seeded.profile });
  const { window: page, errors } = launched;

  await expect(outputLine(page, 3)).toHaveText('42', { timeout: 30_000 });
  expect(errors).toEqual([]);
});

// Installed without Elixir: a Gleam tab on the BEAM has the packages built for its runner's Erlang before it starts.
test("should run a package on the BEAM, built for the runner's Erlang when the tab starts", async () => {
  test.skip(!elixirInstalled(), 'Elixir is not installed here');
  const seeded = seedProfile('import points\npoints.origin()', { environment: 'gleam-beam' });
  root = seeded.root;
  seedStore(seeded.profile, true);
  launched = await launchApp({ userDataDirectory: seeded.profile });
  const { window: page, errors } = launched;

  await expect(outputLine(page, 2)).toHaveText('Point(x: 0, y: 0)', { timeout: BUILD_TIMEOUT_MS });
  expect(errors).toEqual([]);
});
