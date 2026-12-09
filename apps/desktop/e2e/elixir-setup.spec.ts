import { expect, test } from '@playwright/test';
import type { ElectronApplication } from '@playwright/test';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { launchApp, openSettings } from './app.ts';
import { elixirInstalled } from './elixir.ts';
import type { LaunchedApp } from './app.ts';

// Finding Elixir and building the runner, from the settings. Where Elixir
// is not installed, the test that needs it is skipped.

let launched: LaunchedApp | undefined;
let root: string | undefined;

test.afterEach(async () => {
  await launched?.close();
  launched = undefined;
  // A VM halts on its own once the app is gone; on Windows its working folder stays locked until then.
  if (root) rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  root = undefined;
});


const newRoot = (): string => {
  root = mkdtempSync(path.join(os.tmpdir(), 'iskorka-e2e-elixir-'));
  return root;
};

async function answerFolderDialog(app: ElectronApplication, folder: string): Promise<void> {
  await app.evaluate(({ dialog }, chosen) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [chosen] });
  }, folder);
}

test('should find Elixir and build the runner when the settings ask for it', async ({}, testInfo) => {
  test.skip(!elixirInstalled(), 'Elixir is not installed here');
  launched = await launchApp();
  const { app, window } = launched;
  await openSettings(app, window, 'elixir');
  await expect(window.getByTestId('elixir-status')).toHaveAttribute('data-state', 'unknown');
  await window.getByTestId('elixir-check').click();
  await expect(window.getByTestId('elixir-status')).toHaveAttribute('data-state', 'ready', { timeout: 90_000 });
  await expect(window.getByTestId('elixir-status')).toContainText(/Elixir 1\.\d+\.\d+ on Erlang\/OTP \d+/);
  await testInfo.attach('elixir ready', { body: await window.screenshot(), contentType: 'image/png' });
  expect(launched.errors).toEqual([]);
});

test('should say Elixir is missing and how to install it', async ({}, testInfo) => {
  const empty = newRoot();
  launched = await launchApp({ extraEnv: { ISKORKA_BEAM_SEARCH_PATH: empty } });
  const { app, window } = launched;
  await openSettings(app, window, 'elixir');
  await window.getByTestId('elixir-check').click();
  await expect(window.getByTestId('elixir-status')).toHaveAttribute('data-state', 'missing');
  await expect(window.getByTestId('elixir-status')).toContainText('Elixir is not installed');
  await expect(window.getByTestId('elixir-install')).toContainText('brew install elixir');
  await testInfo.attach('elixir missing', { body: await window.screenshot(), contentType: 'image/png' });
  expect(launched.errors).toEqual([]);
});

test('should try only the folder chosen in the settings, and go back to finding it', async () => {
  test.skip(process.platform === 'win32', 'the fake elixir is a shell script');
  const folder = path.join(newRoot(), 'old-elixir', 'bin');
  mkdirSync(folder, { recursive: true });
  writeFileSync(path.join(folder, 'elixir'), '#!/bin/sh\necho "erl=/old/bin/erl"\necho "elixir=1.17.3"\necho "otp=27"\necho "erts=15.0"\n');
  chmodSync(path.join(folder, 'elixir'), 0o755);
  launched = await launchApp({ extraEnv: { ISKORKA_BEAM_SEARCH_PATH: path.join(root as string, 'nothing-here') } });
  const { app, window } = launched;
  await openSettings(app, window, 'elixir');
  await answerFolderDialog(app, folder);
  await window.getByTestId('elixir-folder-choose').click();
  await expect(window.getByTestId('elixir-folder')).toHaveText(folder);
  await window.getByTestId('elixir-check').click();
  await expect(window.getByTestId('elixir-status')).toHaveAttribute('data-state', 'missing');
  await expect(window.getByTestId('elixir-status')).toContainText('Elixir 1.17.3');
  await expect(window.getByTestId('elixir-status')).toContainText('needs 1.20.0 or newer');

  await window.getByTestId('elixir-folder-reset').click();
  await expect(window.getByTestId('elixir-status')).toContainText('Elixir is not installed');
  const saved = JSON.parse(readFileSync(path.join(launched.userDataDirectory, 'settings.json'), 'utf8')) as Record<string, unknown>;
  expect(saved.elixirPath).toBeUndefined();
  expect(launched.errors).toEqual([]);
});
