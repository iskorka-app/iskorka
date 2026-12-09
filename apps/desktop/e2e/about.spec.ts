import { expect, test } from '@playwright/test';
import type { ElectronApplication, Locator, Page } from '@playwright/test';
import { existsSync } from 'node:fs';

import { clickMenuItem, launchApp, openSettings } from './app.ts';
import type { LaunchedApp } from './app.ts';

let launched: LaunchedApp | undefined;

test.afterEach(async () => {
  await launched?.close();
  launched = undefined;
});

const notice = (window: Page, name: string): Locator => window.locator(`[data-testid="notice"][data-name="${name}"]`);

/**
 * Records what the app asks the system to open instead of opening it: a test
 * must never bring up the user's browser or another app over their desktop.
 */
async function recordSystemOpens(app: ElectronApplication): Promise<() => Promise<string[]>> {
  const stubbed = await app.evaluate(({ shell }) => {
    const opened: string[] = [];
    Object.assign(globalThis, { iskorkaOpened: opened });
    const openExternal = async (url: string): Promise<void> => {
      opened.push(url);
    };
    const openPath = async (file: string): Promise<string> => {
      opened.push(file);
      return '';
    };
    shell.openExternal = openExternal;
    shell.openPath = openPath;
    return shell.openExternal === openExternal && shell.openPath === openPath;
  });
  // Clicking on with the real ones in place would open them for real.
  expect(stubbed).toBe(true);
  return () => app.evaluate(() => (globalThis as { iskorkaOpened?: string[] }).iskorkaOpened ?? []);
}

test('should open on About from the menu with the version and the licenses of what the app ships', async () => {
  launched = await launchApp();
  const { app, window, errors } = launched;
  await clickMenuItem(app, 'open-about');
  await expect(window.getByTestId('settings')).toBeVisible();
  await expect(window.getByTestId('settings-section-about')).toHaveAttribute('aria-selected', 'true');
  const version = await app.evaluate(({ app: electronApp }) => electronApp.getVersion());
  await expect(window.getByTestId('about-version')).toHaveText(`Version ${version}`);
  await expect(window.getByTestId('about')).toContainText('MIT License, Copyright (c) 2026 Alexander Sharabarov');

  const search = window.getByTestId('notices-search');
  await search.fill('react');
  await expect(notice(window, 'react')).toBeVisible();
  await search.fill('monaco');
  await expect(notice(window, 'react')).toHaveCount(0);
  const monaco = notice(window, 'monaco-editor');
  await expect(monaco).toBeVisible();
  // Closed, an entry holds no text; opened, its license as the package ships it.
  await expect(monaco.getByTestId('notice-text')).toHaveCount(0);
  await monaco.locator('summary').click();
  await expect(monaco.getByTestId('notice-text').first()).toContainText('Copyright (c) 2016 - present Microsoft Corporation');
  await test.info().attach('a license opened', { body: await window.screenshot(), contentType: 'image/png' });
  expect(errors).toEqual([]);
});

test("should open the app's repository in the browser and the large license files in their default app", async () => {
  launched = await launchApp();
  const { app, window, errors } = launched;
  const opened = await recordSystemOpens(app);
  await openSettings(app, window, 'about');

  await window.getByTestId('about-repository').click();
  await expect.poll(opened).toEqual(['https://github.com/iskorka-app/iskorka']);
  // The window stays on the app: a link never navigates it.
  await expect(window.getByTestId('settings')).toBeVisible();

  await window.getByTestId('chromium-licenses').click();
  await expect.poll(async () => (await opened()).length).toBe(2);
  const chromium = (await opened())[1] ?? '';
  expect(chromium).toMatch(/LICENSES\.chromium\.html$/);
  expect(existsSync(chromium)).toBe(true);

  await window.getByTestId('notices-search').fill('crates');
  const crates = notice(window, 'Rust crates of the Gleam compiler');
  await crates.locator('summary').click();
  await crates.getByTestId('notice-open-file').click();
  await expect.poll(async () => (await opened()).length).toBe(3);
  const gleamCrates = (await opened())[2] ?? '';
  expect(gleamCrates).toMatch(/gleam-licences\.html$/);
  expect(existsSync(gleamCrates)).toBe(true);
  expect(errors).toEqual([]);
});
