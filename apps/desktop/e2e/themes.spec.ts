import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { THEMES, themeById } from '../src/shared/themes.ts';
import { launchApp, openSettings } from './app.ts';
import type { LaunchedApp } from './app.ts';

let launched: LaunchedApp | undefined;
let profile: string | undefined;

test.afterEach(async () => {
  await launched?.close();
  launched = undefined;
  if (profile) rmSync(profile, { recursive: true, force: true });
  profile = undefined;
});

const SAMPLE = [
  "const user = { name: 'Ann', tags: ['admin', 'dev'], age: 30 }",
  'user',
  '// doubled values',
  'const doubled = [1, 2, 3].map((x) => x * 2)',
  "console.log('hello', 42, doubled)",
].join('\n');

function seedProfile(settings?: Record<string, unknown>): string {
  profile = mkdtempSync(path.join(os.tmpdir(), 'iskorka-e2e-themes-'));
  writeFileSync(path.join(profile, 'drafts.json'), JSON.stringify({ open: [{ id: 'sample', code: SAMPLE }], activeId: 'sample', closed: [] }));
  if (settings) writeFileSync(path.join(profile, 'settings.json'), JSON.stringify(settings));
  return profile;
}

/** `rgb(r, g, b)` of a #rrggbb colour, as getComputedStyle reports it. */
function rgb(hex: string): string {
  const [r, g, b] = [1, 3, 5].map((start) => Number.parseInt(hex.slice(start, start + 2), 16));
  return `rgb(${r}, ${g}, ${b})`;
}

const editorBackground = (window: Page) =>
  window.getByTestId('code-editor').locator('.monaco-editor').first().evaluate((element) => getComputedStyle(element).backgroundColor);
const pageBackground = (window: Page) => window.evaluate(() => getComputedStyle(document.body).backgroundColor);

test('should recolour the editor and the interface at once and keep the theme after a restart', async () => {
  const directory = seedProfile();
  launched = await launchApp({ userDataDirectory: directory });
  const { app, window } = launched;
  const dracula = themeById('dracula');
  if (!dracula) throw new Error('no Dracula theme');

  await openSettings(app, window, 'appearance');
  await window.getByTestId('theme').selectOption('dracula');
  await window.keyboard.press('Escape');
  await expect.poll(() => editorBackground(window)).toBe(rgb(dracula.palette.background));
  await expect.poll(() => pageBackground(window)).toBe(rgb(dracula.palette.background));
  const stored = () => {
    const file = path.join(directory, 'settings.json');
    return existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as { theme?: string }).theme : undefined;
  };
  await expect.poll(stored).toBe('dracula');
  expect(launched.errors).toEqual([]);
  await launched.close();

  launched = await launchApp({ userDataDirectory: directory });
  await expect.poll(() => editorBackground(launched?.window as Page)).toBe(rgb(dracula.palette.background));
});

test('should follow the system appearance with the chosen pair', async () => {
  launched = await launchApp({ userDataDirectory: seedProfile({ theme: 'system', lightTheme: 'solarized-light', darkTheme: 'nord' }) });
  const { window } = launched;
  await window.emulateMedia({ colorScheme: 'dark' });
  await expect.poll(() => editorBackground(window)).toBe(rgb(themeById('nord')?.palette.background ?? ''));
  await window.emulateMedia({ colorScheme: 'light' });
  await expect.poll(() => editorBackground(window)).toBe(rgb(themeById('solarized-light')?.palette.background ?? ''));
});

test('should show every theme', async ({}, testInfo) => {
  launched = await launchApp({ userDataDirectory: seedProfile() });
  const { app, window } = launched;
  await expect(window.locator('[data-testid="output-line"][data-line="2"]')).toBeVisible();
  for (const theme of THEMES) {
    await openSettings(app, window, 'appearance');
    await window.getByTestId('theme').selectOption(theme.id);
    await window.keyboard.press('Escape');
    await expect.poll(() => editorBackground(window)).toBe(rgb(theme.palette.background));
    await testInfo.attach(`theme ${theme.name}`, { body: await window.screenshot(), contentType: 'image/png' });
  }
  expect(launched.errors).toEqual([]);
});

test('should colour values in the output with the theme, and in one colour with highlighting off', async ({}, testInfo) => {
  const oneDark = themeById('one-dark');
  const githubLight = themeById('github-light');
  if (!oneDark || !githubLight) throw new Error('a theme is missing');
  const directory = seedProfile({ theme: 'one-dark' });
  launched = await launchApp({ userDataDirectory: directory });
  const { window, errors } = launched;
  const line = window.locator('[data-testid="output-line"][data-line="2"]');
  const stringToken = line.locator('.value-token-string').first();
  const numberToken = line.locator('.value-token-number').first();
  await expect(stringToken).toHaveText("'Ann'");
  await expect(numberToken).toHaveText('30');
  await expect(stringToken).toHaveCSS('color', rgb(oneDark.palette.string));
  await expect(numberToken).toHaveCSS('color', rgb(oneDark.palette.number));
  await expect(line.locator('.value-token-property').first()).toHaveCSS('color', rgb(oneDark.palette.property));
  await testInfo.attach('one dark', { body: await window.screenshot(), contentType: 'image/png' });

  await window.getByTestId('activity-settings').click();
  await window.getByTestId('settings-section-appearance').click();
  await window.getByTestId('theme').selectOption('github-light');
  await expect(stringToken).toHaveCSS('color', rgb(githubLight.palette.string));
  await expect(numberToken).toHaveCSS('color', rgb(githubLight.palette.number));

  await window.getByTestId('output-highlight').uncheck();
  const plain = await line.evaluate((element) => getComputedStyle(element).color);
  await expect(stringToken).toHaveCSS('color', plain);
  await expect(numberToken).toHaveCSS('color', plain);
  await window.keyboard.press('Escape');
  await testInfo.attach('highlighting off', { body: await window.screenshot(), contentType: 'image/png' });
  await expect.poll(() => (JSON.parse(readFileSync(path.join(directory, 'settings.json'), 'utf8')) as { outputHighlight?: boolean }).outputHighlight).toBe(false);
  expect(errors).toEqual([]);
});
