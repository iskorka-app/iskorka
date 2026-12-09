import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { clickMenuItem, launchApp, openSettings } from './app.ts';
import type { LaunchedApp, LaunchOptions } from './app.ts';

let launched: LaunchedApp | undefined;
let profile: string | undefined;

test.afterEach(async () => {
  await launched?.close();
  launched = undefined;
  if (profile) rmSync(profile, { recursive: true, force: true });
  profile = undefined;
});

const SECRET = 'https://secret.example.test';

/** Two drafts that both print the variable. */
function seedProfile(): string {
  profile = mkdtempSync(path.join(os.tmpdir(), 'iskorka-e2e-environment-'));
  const drafts = [
    { id: 'first', code: 'String(process.env.API_URL)' },
    { id: 'second', code: "'second: ' + process.env.API_URL" },
  ];
  writeFileSync(path.join(profile, 'drafts.json'), JSON.stringify({ open: drafts, activeId: 'first', closed: [] }));
  return profile;
}

const environmentFile = (directory: string): string => {
  const file = path.join(directory, 'environment.json');
  return existsSync(file) ? readFileSync(file, 'utf8') : '';
};
const outputLine = (window: Page) => window.locator('[data-testid="output-line"][data-line="1"]');
const variableRow = (window: Page, name: string) => window.locator(`[data-testid="environment-variable"][data-name="${name}"]`);

async function addVariable(current: LaunchedApp, name: string, value: string): Promise<void> {
  await openSettings(current.app, current.window, 'environment');
  await current.window.getByTestId('environment-new-name').fill(name);
  await current.window.getByTestId('environment-new-value').fill(value);
  await current.window.getByTestId('environment-add').click();
  await expect(variableRow(current.window, name)).toBeVisible();
}

async function launch(options: LaunchOptions): Promise<LaunchedApp> {
  launched = await launchApp(options);
  return launched;
}

test('should give a variable from the settings to every draft, stored encrypted and hidden until shown', async ({}, testInfo) => {
  const directory = seedProfile();
  const current = await launch({ userDataDirectory: directory });
  const { app, window } = current;
  await expect(outputLine(window)).toHaveText('undefined');

  await addVariable(current, 'API_URL', SECRET);
  const row = variableRow(window, 'API_URL');
  await expect(row.getByTestId('environment-value')).toHaveText('••••••••');
  await row.getByTestId('environment-show').click();
  await expect(row.getByTestId('environment-value')).toHaveText(SECRET);
  await testInfo.attach('environment', { body: await window.screenshot(), contentType: 'image/png' });
  await window.keyboard.press('Escape');

  // A variable reaches a draft at its next run.
  await clickMenuItem(app, 'run');
  await expect(outputLine(window)).toHaveText(SECRET);
  await window.getByTestId('draft-tab').nth(1).getByTestId('draft-title').click();
  await clickMenuItem(app, 'run');
  await expect(outputLine(window)).toHaveText(`second: ${SECRET}`);

  const stored = environmentFile(directory);
  expect(stored).toContain('encrypted');
  expect(stored).not.toContain(SECRET);
  expect(stored).not.toContain('API_URL');
  expect(current.errors).toEqual([]);
});

test('should warn without a keyring and keep values only until quitting when asked', async () => {
  const directory = seedProfile();
  const withoutKeyring = { userDataDirectory: directory, extraEnv: { ISKORKA_FORCE_PLAINTEXT_SECRETS: '1' } };
  const current = await launch(withoutKeyring);
  await openSettings(current.app, current.window, 'environment');
  await expect(current.window.getByTestId('environment-keyring-missing')).toBeVisible();
  await current.window.getByTestId('environment-keep-in-memory').check();
  await current.window.keyboard.press('Escape');
  await addVariable(current, 'API_URL', SECRET);
  await current.window.keyboard.press('Escape');
  await clickMenuItem(current.app, 'run');
  await expect(outputLine(current.window)).toHaveText(SECRET);
  expect(environmentFile(directory)).not.toContain('encrypted');
  await current.close();

  const restarted = await launch(withoutKeyring);
  await expect(outputLine(restarted.window)).toHaveText('undefined');
  await openSettings(restarted.app, restarted.window, 'environment');
  await expect(restarted.window.getByTestId('environment-keep-in-memory')).toBeChecked();
  await expect(restarted.window.getByTestId('environment-variable')).toHaveCount(0);
});

test('should say where saved variables went when they cannot be decrypted, and start without them', async () => {
  const directory = seedProfile();
  // Sealed with a key this keychain does not have, as after a rename of the app or a reset keyring.
  writeFileSync(path.join(directory, 'environment.json'), JSON.stringify({ encrypted: Buffer.from('v10 sealed with another key').toString('base64') }));
  const current = await launch({ userDataDirectory: directory });
  await expect(outputLine(current.window)).toHaveText('undefined');

  await openSettings(current.app, current.window, 'environment');
  const notice = current.window.getByTestId('environment-kept-aside');
  await expect(notice).toBeVisible();
  await expect(notice).toContainText('could not be decrypted');
  await expect(notice).toContainText(/environment\.json\.broken-\d+/);
  await expect(current.window.getByTestId('environment-variable')).toHaveCount(0);

  await addVariable(current, 'API_URL', SECRET);
  await expect(notice).toBeVisible();
});
