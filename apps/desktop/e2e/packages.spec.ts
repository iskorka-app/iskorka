import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';

import { startLocalRegistry } from '@iskorka/engine-js/testing/local-registry';
import type { FixturePackage, LocalRegistry, LocalRegistryOptions } from '@iskorka/engine-js/testing/local-registry';

import { clickMenuItem, launchApp } from './app.ts';
import type { LaunchedApp } from './app.ts';

// Installing into the package store through the app's installer process,
// from a registry on 127.0.0.1: first through the API the packages panel
// uses, then by clicking through the panel itself.
// The page is `page` here: inside evaluate, `window` is the app's own window.

let launched: LaunchedApp | undefined;
let registry: LocalRegistry | undefined;

test.afterEach(async () => {
  await launched?.close();
  launched = undefined;
  await registry?.close();
  registry = undefined;
});

const FIXTURES: FixturePackage[] = [
  {
    name: 'esm-chunk',
    version: '4.0.0',
    manifest: { type: 'module', exports: './index.js', description: 'Split a list into chunks of a given size' },
    files: { 'index.js': 'export function chunk(list, size) { const out = []; for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size)); return out; }\n' },
  },
  { name: 'cjs-helper', version: '1.0.0', manifest: { main: 'index.js', description: 'A helper' }, files: { 'index.js': "module.exports = 'helper 1.0.0';\n" } },
  { name: '@fixture/scoped', version: '2.0.0', manifest: { type: 'module', exports: './index.js', description: 'A scoped package' }, files: { 'index.js': "export const where = 'scoped';\n" } },
  { name: 'cjs-helper', version: '1.1.0', manifest: { main: 'index.js', description: 'A helper' }, files: { 'index.js': "module.exports = 'helper 1.1.0';\n" } },
];

async function start(options: LocalRegistryOptions = {}): Promise<LaunchedApp> {
  registry = await startLocalRegistry(FIXTURES, options);
  launched = await launchApp({ npmrc: `registry=${registry.url}\n` });
  return launched;
}

async function openPackagesPanel(page: Page): Promise<void> {
  await page.getByTestId('activity-packages').click();
  await expect(page.getByTestId('packages-panel')).toBeVisible();
}

const installedRow = (page: Page, name: string) => page.locator(`[data-testid="package-installed"][data-name="${name}"]`);
const resultRow = (page: Page, name: string) => page.locator(`[data-testid="package-result"][data-name="${name}"]`);

async function typeLines(page: Page, lines: string[]): Promise<void> {
  await page.getByTestId('code-editor').locator('.view-lines').click();
  for (const [index, line] of lines.entries()) {
    if (index > 0) await page.keyboard.press('Enter');
    await page.keyboard.type(line);
  }
}

const outputLine = (page: Page, line: number) => page.locator(`[data-testid="output-line"][data-line="${line}"]`);
const MISSING_CHUNK = "Cannot find package 'esm-chunk'. Install it in the Packages panel.";

test('should install a package that the next run imports, without a restart', async () => {
  const { app, window: page, errors } = await start();
  await typeLines(page, ["import { chunk } from 'esm-chunk'", 'chunk([1, 2, 3, 4], 2)']);
  await expect(outputLine(page, 1).getByTestId('line-error')).toBeVisible();
  await expect(outputLine(page, 1)).toContainText(MISSING_CHUNK);

  await page.evaluate(() => {
    const seen: unknown[] = [];
    Object.assign(window, { packagesChanges: seen });
    window.iskorka.onPackagesChange((installed) => seen.push(installed));
  });
  const installed = await page.evaluate(() => window.iskorka.installPackages(['esm-chunk']));
  expect(installed).toEqual({ ok: true, installed: [{ name: 'esm-chunk', range: '^4.0.0', version: '4.0.0', hasInstallScript: false }] });
  expect(await page.evaluate(() => (window as unknown as { packagesChanges: unknown[] }).packagesChanges)).toHaveLength(1);

  await clickMenuItem(app, 'run');
  await expect(outputLine(page, 2)).toHaveText('[[1, 2], [3, 4]]');
  expect(await page.evaluate(() => window.iskorka.listPackages())).toMatchObject({ ok: true, installed: [{ name: 'esm-chunk' }] });
  expect(errors).toEqual([]);
});

test('should remove a package so that the next run no longer finds it', async () => {
  const { app, window: page } = await start();
  await page.evaluate(() => window.iskorka.installPackages(['esm-chunk']));
  await typeLines(page, ["import { chunk } from 'esm-chunk'", 'chunk([1, 2], 1)']);
  await expect(outputLine(page, 2)).toHaveText('[[1], [2]]');

  expect(await page.evaluate(() => window.iskorka.removePackages(['esm-chunk']))).toEqual({ ok: true, installed: [] });
  await clickMenuItem(app, 'run');
  await expect(outputLine(page, 1)).toContainText(MISSING_CHUNK);
});

test('should answer with an error the user can act on', async () => {
  const { window: page } = await start();
  expect(await page.evaluate(() => window.iskorka.installPackages(['no-such-package']))).toEqual({
    ok: false,
    error: { code: 'E404', message: 'No package named no-such-package in the registry.' },
  });
  expect(await page.evaluate(() => window.iskorka.installPackages(['file:../secrets']))).toMatchObject({ ok: false, error: { code: 'EINVALIDSPEC' } });
  expect(await page.evaluate(() => window.iskorka.installPackages([]))).toMatchObject({ ok: false, error: { code: 'EINVALIDSPEC' } });
  expect(await page.evaluate(() => window.iskorka.listPackages())).toEqual({ ok: true, installed: [] });
});

test('should find a package in the registry and install it from the panel', async ({}, testInfo) => {
  const { app, window: page, errors } = await start();
  await openPackagesPanel(page);
  await expect(page.getByTestId('packages-panel')).toContainText('No packages yet');
  await page.getByTestId('packages-search').fill('chunks');
  await expect(resultRow(page, 'esm-chunk')).toContainText('Split a list into chunks');
  await resultRow(page, 'esm-chunk').getByTestId('package-install').click();

  await expect(installedRow(page, 'esm-chunk')).toContainText('4.0.0');
  await expect(resultRow(page, 'esm-chunk').getByTestId('package-install')).toHaveText('Installed');
  await testInfo.attach('installed', { body: await page.getByTestId('packages-panel').screenshot(), contentType: 'image/png' });

  await typeLines(page, ["import { chunk } from 'esm-chunk'", 'chunk([1, 2, 3], 2)']);
  await expect(outputLine(page, 2)).toHaveText('[[1, 2], [3]]');
  await clickMenuItem(app, 'run');
  await expect(outputLine(page, 2)).toHaveText('[[1, 2], [3]]');
  expect(errors).toEqual([]);
});

test('should install the version the user picks and offer the latest as an update', async () => {
  const { window: page } = await start();
  await openPackagesPanel(page);
  await page.getByTestId('packages-search').fill('helper');
  await resultRow(page, 'cjs-helper').getByTestId('package-versions-toggle').click();
  const versions = resultRow(page, 'cjs-helper').getByTestId('package-versions');
  await expect(versions).toContainText('latest 1.1.0');
  await versions.locator('[data-testid="package-version"][data-version="1.0.0"]').click();

  await expect(installedRow(page, 'cjs-helper')).toContainText('1.0.0');
  await expect(versions.locator('[data-testid="package-version"][data-version="1.0.0"]')).toBeDisabled();
  await expect(resultRow(page, 'cjs-helper').getByTestId('package-install')).toHaveText('Update');
  await typeLines(page, ["require('cjs-helper')"]);
  await expect(outputLine(page, 1)).toHaveText('helper 1.0.0');
});

test('should remove a package from the panel', async () => {
  const { window: page } = await start();
  await page.evaluate(() => window.iskorka.installPackages(['esm-chunk']));
  await openPackagesPanel(page);
  await installedRow(page, 'esm-chunk').getByTestId('package-remove').click();
  await expect(installedRow(page, 'esm-chunk')).toHaveCount(0);
  await expect(page.getByTestId('packages-panel')).toContainText('No packages yet');
});

test('should not install what is typed in the search box on Enter', async () => {
  const { window: page } = await start();
  await openPackagesPanel(page);
  await page.getByTestId('packages-search').fill('esm-chunk');
  await expect(resultRow(page, 'esm-chunk')).toBeVisible();
  await page.getByTestId('packages-search').press('Enter');
  await expect(page.getByTestId('packages-status')).toHaveCount(0);

  await typeLines(page, ['40 + 2']);
  await expect(outputLine(page, 1)).toHaveText('42');
  await expect(page.getByTestId('packages-status')).toHaveCount(0);
  await expect(installedRow(page, 'esm-chunk')).toHaveCount(0);
  await expect(page.getByTestId('packages-panel')).not.toContainText('Enter installs');
});

test('should keep running code in the editor while an install takes long', async () => {
  const { window: page } = await start({ tarballDelayMs: 4000 });
  await openPackagesPanel(page);
  await page.getByTestId('packages-search').fill('esm-chunk');
  await resultRow(page, 'esm-chunk').getByTestId('package-install').click();
  await expect(page.getByTestId('packages-status')).toHaveText('Installing esm-chunk…');

  await typeLines(page, ['40 + 2']);
  await expect(outputLine(page, 1)).toHaveText('42');
  await expect(page.getByTestId('packages-status')).toBeVisible();

  await expect(installedRow(page, 'esm-chunk')).toBeVisible({ timeout: 15_000 });
  await expect(page.getByTestId('packages-status')).toHaveCount(0);
});

test('should not start the installer process until the packages panel opens', async () => {
  const { app, window: page } = await start();
  const installerRunning = () =>
    app.evaluate(({ app: electronApp }) => electronApp.getAppMetrics().some((metric) => metric.name === 'iskorka-package-host'));
  await typeLines(page, ['1 + 1']);
  await expect(outputLine(page, 1)).toHaveText('2');
  expect(await installerRunning()).toBe(false);

  await openPackagesPanel(page);
  await expect(page.getByTestId('packages-panel')).toContainText('No packages yet');
  expect(await installerRunning()).toBe(true);
});

test('should let a tab opened before the install import the package on its next run', async () => {
  const { app, window: page } = await start();
  await typeLines(page, ["import { chunk } from 'esm-chunk'", 'chunk([5, 6], 1)']);
  await expect(outputLine(page, 1)).toContainText(MISSING_CHUNK);

  await page.getByTestId('new-draft').click();
  await openPackagesPanel(page);
  await page.getByTestId('packages-search').fill('esm-chunk');
  await resultRow(page, 'esm-chunk').getByTestId('package-install').click();
  await expect(installedRow(page, 'esm-chunk')).toBeVisible();

  await page.getByTestId('draft-title').first().click();
  await clickMenuItem(app, 'run');
  await expect(outputLine(page, 2)).toHaveText('[[5], [6]]');
});

test('should install a scoped package and import it', async () => {
  const { window: page } = await start();
  await openPackagesPanel(page);
  await page.getByTestId('packages-search').fill('scoped');
  await resultRow(page, '@fixture/scoped').getByTestId('package-install').click();
  await expect(installedRow(page, '@fixture/scoped')).toContainText('2.0.0');
  await typeLines(page, ["import { where } from '@fixture/scoped'", 'where']);
  await expect(outputLine(page, 2)).toHaveText('scoped');
});
