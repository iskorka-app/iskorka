import { expect, test } from '@playwright/test';
import type { ElectronApplication } from '@playwright/test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { IncomingHttpHeaders } from 'node:http';
import type { AddressInfo, Server } from 'node:net';
import os from 'node:os';
import path from 'node:path';

import { FIRST_CHECK_DELAY_MS } from '../src/main/updates.ts';
import { INSTALL_COMMAND } from '../src/shared/updates.ts';
import { clickMenuItem, launchApp, openSettings } from './app.ts';
import type { LaunchedApp } from './app.ts';

// Update checks against releases served from here: ISKORKA_UPDATE_FEED makes
// the app ask this server instead of GitHub, with the Mac's release check on
// every platform. The built app checks nothing otherwise.

const LATEST_PATH = '/repos/iskorka-app/iskorka/releases/latest';
// Newer than the app, and than Electron's version, which an unpackaged app reports.
const NEWER_VERSION = '999.0.0';
const NEWER_PAGE = `https://github.com/iskorka-app/iskorka/releases/tag/v${NEWER_VERSION}`;
/** The launch check, and time for it to arrive. */
const LAUNCH_CHECK_WAIT_MS = FIRST_CHECK_DELAY_MS + 5000;

let launched: LaunchedApp | undefined;
let server: Server | undefined;
let profile: string | undefined;

test.afterEach(async () => {
  await launched?.close();
  launched = undefined;
  await new Promise((resolve) => (server ? server.close(resolve) : resolve(undefined)));
  server = undefined;
  if (profile) rmSync(profile, { recursive: true, force: true });
  profile = undefined;
});

interface Answer {
  status: number;
  body: unknown;
}

const releaseOf = (version: string): Answer => ({
  status: 200,
  body: { tag_name: `v${version}`, html_url: `https://github.com/iskorka-app/iskorka/releases/tag/v${version}`, draft: false, prerelease: false },
});

/** Serves the latest release, as `answer()` has it at the time; records every request. */
async function serveReleases(answer: () => Answer): Promise<{ feed: string; requests: Array<{ url: string | undefined; headers: IncomingHttpHeaders }> }> {
  const requests: Array<{ url: string | undefined; headers: IncomingHttpHeaders }> = [];
  server = createServer((request, response) => {
    requests.push({ url: request.url, headers: request.headers });
    const { status, body } = request.url === LATEST_PATH ? answer() : { status: 404, body: { message: 'Not Found' } };
    response.writeHead(status, { 'Content-Type': 'application/json' });
    response.end(JSON.stringify(body));
  });
  await new Promise<void>((resolve) => server?.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return { feed: `http://127.0.0.1:${port}`, requests };
}

type SystemProbe = typeof globalThis & { copiedText?: string; openedUrls?: string[] };

/** As main names the app: Iskorka packaged, Electron's name and version when the built main runs on its own. */
const appIdentity = (app: ElectronApplication): Promise<{ name: string; version: string }> =>
  app.evaluate(({ app: electronApp }) => ({ name: electronApp.name, version: electronApp.getVersion() }));

const availableText = (name: string): string => `${name} ${NEWER_VERSION} is out. Quit ${name}, then run in Terminal:`;

/** A test must never touch the user's clipboard or bring up their browser: main's clipboard and shell record instead. */
async function recordClipboardAndLinks(app: ElectronApplication): Promise<void> {
  const stubbed = await app.evaluate(({ clipboard, shell }) => {
    const probe = globalThis as SystemProbe;
    probe.openedUrls = [];
    const writeText = async (text: string): Promise<void> => {
      probe.copiedText = text;
    };
    const openExternal = async (url: string): Promise<void> => {
      probe.openedUrls?.push(url);
    };
    clipboard.writeText = writeText;
    shell.openExternal = openExternal;
    return clipboard.writeText === writeText && shell.openExternal === openExternal;
  });
  expect(stubbed).toBe(true);
}

test('should offer a newer release at launch with the command that installs it', async () => {
  const { feed, requests } = await serveReleases(() => releaseOf(NEWER_VERSION));
  launched = await launchApp({ extraEnv: { ISKORKA_UPDATE_FEED: feed } });
  const { app, window, errors } = launched;
  await recordClipboardAndLinks(app);

  const { name } = await appIdentity(app);
  const notice = window.getByTestId('update-notice');
  await expect(notice).toBeVisible({ timeout: LAUNCH_CHECK_WAIT_MS });
  await expect(window.getByTestId('update-notice-text')).toHaveText(availableText(name));
  await expect(window.getByTestId('update-command')).toHaveText(INSTALL_COMMAND);
  expect(requests).toHaveLength(1);
  expect(requests[0]?.headers.accept).toBe('application/vnd.github+json');
  // Under the code and the output, not over them.
  const panes = await window.locator('.panes').boundingBox();
  const line = await notice.boundingBox();
  expect(panes && line && panes.y + panes.height <= line.y + 0.5).toBe(true);
  await test.info().attach('update notice', { body: await window.screenshot(), contentType: 'image/png' });

  await window.getByTestId('update-copy').click();
  await expect.poll(() => app.evaluate(() => (globalThis as SystemProbe).copiedText)).toBe(INSTALL_COMMAND);
  await expect(window.getByTestId('update-copy')).toHaveText('Copied');
  await window.getByTestId('update-whats-new').click();
  await expect.poll(() => app.evaluate(() => (globalThis as SystemProbe).openedUrls)).toEqual([NEWER_PAGE]);

  await window.getByTestId('update-dismiss').click();
  await expect(notice).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('should say from the menu that the version is the latest one, or that it could not check', async () => {
  let answer: Answer = { status: 500, body: {} };
  const { feed } = await serveReleases(() => answer);
  launched = await launchApp({ extraEnv: { ISKORKA_UPDATE_FEED: feed } });
  const { app, window, errors } = launched;
  const { name, version } = await appIdentity(app);
  answer = releaseOf(version);

  await clickMenuItem(app, 'check-for-updates');
  await expect(window.getByTestId('update-notice-text')).toHaveText(`${name} ${version} is the latest version.`);
  await window.getByTestId('update-dismiss').click();
  await expect(window.getByTestId('update-notice')).toHaveCount(0);

  answer = { status: 500, body: {} };
  await clickMenuItem(app, 'check-for-updates');
  await expect(window.getByTestId('update-notice-text')).toHaveText('Could not check for updates. Check the connection and try again.');
  expect(errors).toEqual([]);
});

test('should ask nothing with automatic checks off, and still check from the menu', async () => {
  const { feed, requests } = await serveReleases(() => releaseOf(NEWER_VERSION));
  profile = mkdtempSync(path.join(os.tmpdir(), 'iskorka-e2e-updates-'));
  // As the settings store keeps it: only what differs from the defaults.
  writeFileSync(path.join(profile, 'settings.json'), JSON.stringify({ version: 2, checkForUpdates: false }));
  launched = await launchApp({ userDataDirectory: profile, extraEnv: { ISKORKA_UPDATE_FEED: feed } });
  const { app, window, errors } = launched;
  await openSettings(app, window, 'general');
  await expect(window.getByTestId('check-for-updates')).not.toBeChecked();
  await window.keyboard.press('Escape');
  await expect(window.getByTestId('settings')).toBeHidden();

  await window.waitForTimeout(LAUNCH_CHECK_WAIT_MS);
  expect(requests).toHaveLength(0);
  await expect(window.getByTestId('update-notice')).toHaveCount(0);

  // The server answers: the setting, not the test, kept the app quiet.
  await clickMenuItem(app, 'check-for-updates');
  await expect(window.getByTestId('update-notice-text')).toHaveText(availableText((await appIdentity(app)).name));
  expect(requests).toHaveLength(1);
  expect(errors).toEqual([]);
});

test('should check automatically by default, a setting existing profiles get too', async () => {
  profile = mkdtempSync(path.join(os.tmpdir(), 'iskorka-e2e-updates-'));
  // Saved before the setting existed.
  writeFileSync(path.join(profile, 'settings.json'), JSON.stringify({ version: 2, showUndefined: true }));
  launched = await launchApp({ userDataDirectory: profile });
  const { app, window, errors } = launched;
  await openSettings(app, window, 'general');
  const setting = window.getByTestId('check-for-updates');
  await expect(setting).toBeChecked();
  await setting.uncheck();
  const settingsFile = path.join(profile, 'settings.json');
  await expect.poll(() => JSON.parse(readFileSync(settingsFile, 'utf8')) as Record<string, unknown>).toEqual({ version: 2, showUndefined: true, checkForUpdates: false });
  expect(errors).toEqual([]);
});
