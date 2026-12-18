import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';

import { startLocalRegistry } from '@iskorka/engine-js/testing/local-registry';
import type { FixturePackage, LocalRegistry } from '@iskorka/engine-js/testing/local-registry';

import { launchApp } from './app.ts';
import type { LaunchedApp } from './app.ts';

// npm settings, install scripts and the download cache, from a registry on
// 127.0.0.1, through the packages panel as a user would.

let launched: LaunchedApp | undefined;
let registry: LocalRegistry | undefined;

test.afterEach(async () => {
  await launched?.close();
  launched = undefined;
  await registry?.close();
  registry = undefined;
});

const CHUNK: FixturePackage = {
  name: 'esm-chunk',
  version: '4.0.0',
  manifest: { type: 'module', exports: './index.js' },
  files: { 'index.js': 'export function chunk(list, size) { const out = []; for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size)); return out; }\n' },
};
const SCRIPTED: FixturePackage = {
  name: 'scripted',
  version: '1.0.0',
  manifest: { main: 'index.js', scripts: { postinstall: "node -e \"require('fs').writeFileSync('postinstall-ran', '')\"" } },
  files: { 'index.js': "module.exports = 'scripted';\n" },
};

async function searchPanel(page: Page, name: string): Promise<void> {
  if (!(await page.getByTestId('packages-panel').isVisible())) await page.getByTestId('activity-packages').click();
  await page.getByTestId('packages-search').fill('');
  await page.getByTestId('packages-search').fill(name);
}

async function installFromPanel(page: Page, name: string): Promise<void> {
  await searchPanel(page, name);
  await page.locator(`[data-testid="package-result"][data-name="${name}"]`).getByTestId('package-install').click();
}

const installedRow = (page: Page, name: string) => page.locator(`[data-testid="package-installed"][data-name="${name}"]`);

test('should install from a private registry with a token kept in the environment variables', async () => {
  registry = await startLocalRegistry([CHUNK], { token: 'secret-token' });
  const host = new URL(registry.url).host;
  launched = await launchApp({ npmrc: `registry=${registry.url}\n//${host}/:_authToken=\${NPM_TOKEN}\n` });
  const { window: page } = launched;

  await searchPanel(page, 'esm-chunk');
  await expect(page.getByTestId('packages-panel')).toContainText(
    `.npmrc uses \${NPM_TOKEN} in //${host}/:_authToken, which is not set. Add NPM_TOKEN in Environment variables.`,
  );

  await page.getByTestId('activity-environment').click();
  await page.getByTestId('environment-new-name').fill('NPM_TOKEN');
  await page.getByTestId('environment-new-value').fill('secret-token');
  await page.getByTestId('environment-add').click();
  await expect(page.locator('[data-testid="environment-variable"][data-name="NPM_TOKEN"]')).toBeVisible();

  await installFromPanel(page, 'esm-chunk');
  await expect(installedRow(page, 'esm-chunk')).toContainText('4.0.0');
  await expect(page.getByTestId('packages-panel')).not.toContainText('secret-token');
});

test('should mark a package whose install scripts did not run', async () => {
  registry = await startLocalRegistry([SCRIPTED, CHUNK]);
  launched = await launchApp({ npmrc: `registry=${registry.url}\n` });
  const { window: page } = launched;
  await installFromPanel(page, 'scripted');
  await expect(installedRow(page, 'scripted').getByTestId('package-install-scripts')).toHaveAttribute('aria-label', /install scripts did not run/);
  await installFromPanel(page, 'esm-chunk');
  await expect(installedRow(page, 'esm-chunk')).toBeVisible();
  await expect(installedRow(page, 'esm-chunk').getByTestId('package-install-scripts')).toHaveCount(0);
});

test('should install a package again without the network, from the download cache', async () => {
  registry = await startLocalRegistry([CHUNK]);
  launched = await launchApp({ npmrc: `registry=${registry.url}\nfetch-retries=0\n` });
  const { window: page } = launched;
  await installFromPanel(page, 'esm-chunk');
  await expect(installedRow(page, 'esm-chunk')).toBeVisible();
  await installedRow(page, 'esm-chunk').getByTestId('package-remove').click();
  await expect(installedRow(page, 'esm-chunk')).toHaveCount(0);

  await registry.close();
  registry = undefined;
  await installFromPanel(page, 'esm-chunk');
  await expect(installedRow(page, 'esm-chunk')).toContainText('4.0.0');
  await expect(page.getByTestId('packages-error')).toHaveCount(0);

  await page.getByTestId('code-editor').locator('.view-lines').click();
  await page.keyboard.type("import { chunk } from 'esm-chunk'");
  await page.keyboard.press('Enter');
  await page.keyboard.type('chunk([1, 2, 3], 2)');
  await expect(page.locator('[data-testid="output-line"][data-line="2"]')).toHaveText('[[1, 2], [3]]');
});
