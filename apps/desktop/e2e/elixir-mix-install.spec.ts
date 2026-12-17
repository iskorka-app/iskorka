import { expect, test } from '@playwright/test';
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
