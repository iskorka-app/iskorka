import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { existsSync, rmSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { launchApp } from './app.ts';
import type { LaunchedApp } from './app.ts';
import { BUILD_TIMEOUT_MS, elixirInstalled, outputLine, seedProfile } from './elixir.ts';

// Mix.install in an Elixir tab, with a package from a folder: no network.
// Skipped where Elixir is not installed.

/** The first install compiles the package: seconds on a slow runner. */
const INSTALL_TIMEOUT_MS = BUILD_TIMEOUT_MS + 60_000;
// Elixir reads a backslash in a string as an escape: the path goes with forward slashes.
const GREETER = fileURLToPath(new URL('../../../engines/beam/test/fixtures/mix_install/greeter', import.meta.url)).replaceAll('\\', '/');
const INSTALL_GREETER = `Mix.install([{:greeter, path: "${GREETER}"}])`;
const PARTING = fileURLToPath(new URL('../../../engines/beam/test/fixtures/mix_install/parting', import.meta.url)).replaceAll('\\', '/');
const INSTALL_PARTING = `Mix.install([{:parting, path: "${PARTING}"}])`;
// Slow takes 1.5 s to build: time to edit the code while it installs.
const SLOW = fileURLToPath(new URL('../../../engines/beam/test/fixtures/mix_install/slow', import.meta.url)).replaceAll('\\', '/');
const INSTALL_SLOW = `Mix.install([{:slow, path: "${SLOW}"}])`;

let launched: LaunchedApp | undefined;
let root: string | undefined;

test.beforeEach(() => {
  test.skip(!elixirInstalled(), 'Elixir is not installed here');
});

test.afterEach(async () => {
  await launched?.close();
  launched = undefined;
  // A tab's VM halts on its own once the app is gone; on Windows its working folder stays locked until then.
  if (root) rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  root = undefined;
});

test("should install a package into the app's own folder and show what Mix printed on the line", async ({}, testInfo) => {
  test.setTimeout(INSTALL_TIMEOUT_MS + 30_000);
  const seeded = seedProfile(`${INSTALL_GREETER}\nGreeter.hello("you")`, { environment: 'beam' });
  root = seeded.root;
  launched = await launchApp({ userDataDirectory: seeded.profile });
  const { window, errors } = launched;

  await expect(outputLine(window, 2)).toHaveText('"hello, you"', { timeout: INSTALL_TIMEOUT_MS });
  await expect(outputLine(window, 1)).toContainText('greeter');
  await testInfo.attach('installed', { body: await window.screenshot(), contentType: 'image/png' });
  expect(existsSync(path.join(seeded.profile, 'elixir-packages', 'installs'))).toBe(true);
  expect(errors).toEqual([]);
});

/** Puts `code` in the editor in one edit, as a paste does, without the clipboard. */
async function replaceCode(window: Page, code: string): Promise<void> {
  await window.getByTestId('code-editor').locator('.view-lines').click();
  await window.keyboard.press('ControlOrMeta+A');
  await window.keyboard.insertText(code);
}

test('should run code that asks for other packages, in a fresh VM, without an error', async () => {
  test.setTimeout(2 * INSTALL_TIMEOUT_MS);
  const seeded = seedProfile(`${INSTALL_GREETER}\nGreeter.hello("you")`, { environment: 'beam' });
  root = seeded.root;
  launched = await launchApp({ userDataDirectory: seeded.profile });
  const { window, errors } = launched;
  await expect(outputLine(window, 2)).toHaveText('"hello, you"', { timeout: INSTALL_TIMEOUT_MS });

  await replaceCode(window, `${INSTALL_PARTING}\nParting.bye("you")`);
  await expect(outputLine(window, 2)).toHaveText('"bye, you"', { timeout: INSTALL_TIMEOUT_MS });
  await expect(window.getByTestId('run-error')).toHaveCount(0);
  await expect(window.getByTestId('line-error')).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('should run the code as it is after an install that was going while it was edited', async () => {
  test.setTimeout(INSTALL_TIMEOUT_MS + 30_000);
  const seeded = seedProfile(`${INSTALL_SLOW}\nSlow.hi()`, { environment: 'beam' });
  root = seeded.root;
  launched = await launchApp({ userDataDirectory: seeded.profile });
  const { window, errors } = launched;
  await expect(outputLine(window, 1)).toContainText('Compiling', { timeout: INSTALL_TIMEOUT_MS });

  await replaceCode(window, `${INSTALL_SLOW}\nSlow.hi() <> "!"`);
  await expect(outputLine(window, 2)).toHaveText('"hi after :ok!"', { timeout: INSTALL_TIMEOUT_MS });
  await expect(window.getByTestId('line-error')).toHaveCount(0);
  expect(errors).toEqual([]);
});
