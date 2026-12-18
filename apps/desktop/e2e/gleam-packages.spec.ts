import { expect, test } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { launchApp } from './app.ts';
import type { LaunchedApp } from './app.ts';
import { outputLine, seedProfile } from './elixir.ts';

// Hex packages in a Gleam tab, from the package store in the profile, which
// the app's native gleam builds. The store's packages here are path
// dependencies built before the app starts, so nothing reaches hex.pm.

const REPOSITORY = fileURLToPath(new URL('../../../', import.meta.url));
const ENGINE_GLEAM = path.join(REPOSITORY, 'packages', 'engine-gleam');
const GLEAM = path.join(ENGINE_GLEAM, 'native', `${process.platform}-${process.arch}`, process.platform === 'win32' ? 'gleam.exe' : 'gleam');

let launched: LaunchedApp | undefined;
let root: string | undefined;

test.afterEach(async () => {
  await launched?.close();
  launched = undefined;
  if (root) rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  root = undefined;
});

/** The profile's package store with fixture `c`, on the vendored stdlib's sources as gleam_stdlib, built for JavaScript. */
function seedStore(profile: string): void {
  const store = path.join(profile, 'gleam-packages');
  const fixtures = path.join(path.dirname(profile), 'fixtures');
  cpSync(path.join(ENGINE_GLEAM, 'test', 'fixtures', 'packages', 'c'), path.join(fixtures, 'c'), { recursive: true });
  cpSync(path.join(ENGINE_GLEAM, 'vendor', 'stdlib', 'src'), path.join(fixtures, 'gleam_stdlib', 'src'), { recursive: true });
  writeFileSync(path.join(fixtures, 'gleam_stdlib', 'gleam.toml'), 'name = "gleam_stdlib"\nversion = "1.2.0"\n');
  mkdirSync(path.join(store, 'src'), { recursive: true });
  writeFileSync(path.join(store, 'gleam.toml'), 'name = "iskorka_packages"\nversion = "1.0.0"\n\n[dependencies]\nc = { path = "../../fixtures/c" }\ngleam_stdlib = { path = "../../fixtures/gleam_stdlib" }\n');
  execFileSync(GLEAM, ['build', '--target', 'javascript'], { cwd: store, stdio: 'pipe' });
}

test('should run a package of the store in a Gleam tab, and run the tab again once the package is gone', async () => {
  const seeded = seedProfile('import c\nimport gleam/option\noption.unwrap(c.maybe_double(21), 0)', { environment: 'gleam-js' });
  root = seeded.root;
  seedStore(seeded.profile);
  launched = await launchApp({ userDataDirectory: seeded.profile });
  const { window: page, errors } = launched;
  await expect(outputLine(page, 3)).toHaveText('42', { timeout: 15_000 });

  const removed = await page.evaluate(() => window.iskorka.removeGleamPackages(['c']));

  // gleam_stdlib comes with the app: it is not among what the user installed.
  expect(removed).toEqual({ ok: true, installed: [] });
  await expect(outputLine(page, 1).getByTestId('line-error')).toContainText('Unknown module', { timeout: 15_000 });
  expect(errors).toEqual([]);
});
