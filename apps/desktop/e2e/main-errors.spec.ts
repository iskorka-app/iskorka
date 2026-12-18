import { expect, test } from '@playwright/test';
import type { ElectronApplication } from '@playwright/test';
import { mkdirSync, readFileSync, rmSync } from 'node:fs';
import path from 'node:path';

import { launchApp, openSettings } from './app.ts';
import type { LaunchedApp } from './app.ts';

interface MainProbe {
  shownErrorBoxes?: string[];
  copiedText?: string;
  tick?: () => void;
}

let launched: LaunchedApp | undefined;

test.afterEach(async () => {
  await launched?.close();
  launched = undefined;
});

/** Electron's own dialog would call showErrorBox; here it records instead, so a test can tell it never came. */
async function recordErrorBoxes(app: ElectronApplication): Promise<void> {
  await app.evaluate(({ dialog }) => {
    const shown: string[] = [];
    (globalThis as MainProbe).shownErrorBoxes = shown;
    dialog.showErrorBox = (title, content) => shown.push(`${title}: ${content}`);
  });
}

const shownErrorBoxes = (app: ElectronApplication): Promise<string[] | undefined> => app.evaluate(() => (globalThis as MainProbe).shownErrorBoxes);

/** Throws from a timer of main, as a bug in a callback would. */
const throwInMain = (app: ElectronApplication, message: string): Promise<void> =>
  app.evaluate((_electron, text) => {
    setTimeout(() => {
      throw new Error(text);
    });
  }, message);

const mainLog = (userDataDirectory: string): string => readFileSync(path.join(userDataDirectory, 'logs', 'main.log'), 'utf8');

// An uncaught exception of main showed Electron's native dialog on top of the
// user's desktop. Now it is logged and shown as a quiet line in the window;
// under test it also goes to stderr and fails the test through `errors`.
test('should show an uncaught exception of main as a line in the window, not a dialog', async () => {
  launched = await launchApp();
  const { app, window, errors, userDataDirectory } = launched;
  await recordErrorBoxes(app);

  await throwInMain(app, 'thrown in main by a test');

  await expect(window.getByTestId('main-error-notice')).toBeVisible();
  await expect(window.getByTestId('main-error-message')).toHaveText('thrown in main by a test');
  await expect.poll(() => errors.find((error) => error.includes('thrown in main by a test'))).toBeTruthy();
  expect(await shownErrorBoxes(app)).toEqual([]);
  expect(mainLog(userDataDirectory)).toMatch(/uncaught Iskorka .*\nError: thrown in main by a test\n\s+at /);
  await window.emulateMedia({ colorScheme: 'light' });
  await test.info().attach('main error line, light', { body: await window.screenshot(), contentType: 'image/png' });
  await window.emulateMedia({ colorScheme: 'dark' });
  await test.info().attach('main error line, dark', { body: await window.screenshot(), contentType: 'image/png' });
  // The error is expected here; other tests fail on any.
  errors.length = 0;
});

test('should show a rejected promise of main that nothing handled', async () => {
  launched = await launchApp();
  const { app, window, errors, userDataDirectory } = launched;
  await recordErrorBoxes(app);

  await app.evaluate(() => {
    void Promise.reject(new Error('rejected in main by a test'));
  });

  await expect(window.getByTestId('main-error-message')).toHaveText('rejected in main by a test');
  await expect.poll(() => errors.find((error) => error.includes('rejected in main by a test'))).toBeTruthy();
  expect(mainLog(userDataDirectory)).toContain('rejection Iskorka');
  expect(await shownErrorBoxes(app)).toEqual([]);
  errors.length = 0;
});

test('should count a repeated error in one line, and keep it hidden once dismissed', async () => {
  launched = await launchApp();
  const { app, window, errors, userDataDirectory } = launched;
  await recordErrorBoxes(app);
  // One place in main throwing again and again, as a broken timer would.
  await app.evaluate(() => {
    const fail = (): void => {
      throw new Error('thrown on every tick');
    };
    (globalThis as MainProbe).tick = () => setTimeout(fail);
  });
  const tick = (): Promise<void> => app.evaluate(() => (globalThis as MainProbe).tick?.());

  await tick();
  await tick();
  await expect(window.getByTestId('main-error-count')).toHaveText('×2');
  await expect(window.getByTestId('main-error-notice')).toHaveCount(1);

  await window.getByTestId('main-error-dismiss').click();
  await expect(window.getByTestId('main-error-notice')).toHaveCount(0);
  await tick();
  await expect.poll(() => mainLog(userDataDirectory).match(/thrown on every tick/g)?.length).toBe(3);
  await expect(window.getByTestId('main-error-notice')).toHaveCount(0);

  await throwInMain(app, 'a different error');
  await expect(window.getByTestId('main-error-message')).toHaveText('a different error');
  await expect(window.getByTestId('main-error-count')).toHaveCount(0);
  expect(await shownErrorBoxes(app)).toEqual([]);
  errors.length = 0;
});

test('should copy the details of the error: version, stack and where the log is', async () => {
  launched = await launchApp();
  const { app, window, errors } = launched;
  // A test must never touch the user's real clipboard.
  await app.evaluate(({ clipboard }) => {
    clipboard.writeText = async (text: string) => {
      (globalThis as MainProbe).copiedText = text;
    };
  });
  await throwInMain(app, 'thrown for its details');

  await window.getByTestId('main-error-copy').click();
  await expect(window.getByTestId('main-error-copy')).toHaveText('Copied');
  const copied = await app.evaluate(() => (globalThis as MainProbe).copiedText);
  expect(copied).toMatch(/^Iskorka \S+ on \w+-\w+\n/);
  expect(copied).toContain('Error: thrown for its details\n    at ');
  expect(copied).toMatch(/\nLog: .*main\.log$/);
  errors.length = 0;
});

// A failure with an owner says what it cost: here a settings save that cannot
// write (a folder where its temporary file goes). Main stays up and runs code.
test('should say the settings were not saved when they cannot be written, and keep working', async () => {
  launched = await launchApp();
  const { app, window, errors, userDataDirectory } = launched;
  await recordErrorBoxes(app);
  mkdirSync(path.join(userDataDirectory, 'settings.json.tmp'));

  await openSettings(app, window, 'general');
  await window.getByTestId('show-undefined').check();

  await expect(window.getByTestId('main-error-message')).toHaveText('The settings were not saved');
  expect(mainLog(userDataDirectory)).toMatch(/ipc:settings:save .*\nError: The settings were not saved\n[\s\S]*Caused by: Error: E\w+: .*settings\.json\.tmp/);
  await window.keyboard.press('Escape');
  await window.getByTestId('code-editor').locator('.view-lines').click();
  await window.keyboard.type('1 + 2');
  await expect(window.locator('[data-testid="output-line"][data-line="1"]')).toHaveText('3');
  expect(await shownErrorBoxes(app)).toEqual([]);
  expect(errors.filter((error) => !error.includes('The settings were not saved'))).toEqual([]);
  errors.length = 0;
});

// A main that fails while it starts used to leave a process with no window,
// or Electron's dialog. It opens a window of its own that says so instead.
for (const stage of ['load', 'ready'] as const) {
  test(`should open a window that says the app could not start when main fails at ${stage}`, async () => {
    launched = await launchApp({ extraEnv: { ISKORKA_TEST_FAIL_STARTUP: stage } });
    const { app, window, errors, userDataDirectory } = launched;

    await expect(window.getByRole('heading')).toHaveText(/could not start/);
    await expect(window.getByTestId('startup-failure-details')).toContainText(`startup failed on purpose at ${stage}`);
    await expect(window.getByTestId('startup-failure-details')).toContainText('main.log');
    expect(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)).toBe(1);
    expect(mainLog(userDataDirectory)).toContain(`Error: startup failed on purpose at ${stage}`);
    // Not checked on stderr: a failure this early can be printed before Playwright hands over the process's stderr. The log above has it.
    await test.info().attach(`startup failure at ${stage}`, { body: await window.screenshot(), contentType: 'image/png' });

    // Quit ends the process: nothing is left running without a window.
    const exited = new Promise<number | null>((resolve) => app.process().once('exit', resolve));
    // The click can come back after the window and the app are already gone: that is the quit working.
    await window
      .getByRole('button', { name: 'Quit' })
      .click()
      .catch((error: Error) => {
        if (!error.message.includes('has been closed')) throw error;
      });
    expect(await exited).toBe(0);
    errors.length = 0;
    // The app is gone, so close() has nothing to close: only its throwaway profile is left to remove.
    launched = undefined;
    rmSync(userDataDirectory, { recursive: true, force: true });
  });
}
