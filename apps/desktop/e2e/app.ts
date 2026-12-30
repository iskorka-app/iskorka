import { _electron as electron, expect, test } from '@playwright/test';
import type { ElectronApplication, Page } from '@playwright/test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const MAIN_ENTRY = fileURLToPath(new URL('../out/main/index.js', import.meta.url));
const BEAM_RUNNER_CACHE = path.join(os.tmpdir(), 'iskorka-e2e-beam-runner');
// Includes the main process's own show fallback (1 s after load) on slow CI runners.
const WINDOW_VISIBLE_TIMEOUT_MS = 15_000;
// A main that throws while it loads creates no window: Electron shows a modal
// error dialog instead, on the user's screen even for an invisible test
// window, until the process ends. Ending it after this wait keeps the dialog
// up for seconds, not for the whole test timeout.
const FIRST_WINDOW_TIMEOUT_MS = 20_000;
/** Starts each line main prints for an uncaught error (main/main-errors.ts). */
const UNCAUGHT_MARK = '[iskorka:uncaught]';
/** A process the app left behind may hold its stderr open; close() does not wait for that one. */
const STDERR_END_TIMEOUT_MS = 2000;

/** Settles once the stream has given all it had, or after a while. */
function endOf(stream: NodeJS.ReadableStream | null): Promise<void> {
  if (!stream || !stream.readable) return Promise.resolve();
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, STDERR_END_TIMEOUT_MS);
    stream.once('end', () => {
      clearTimeout(timer);
      resolve();
    });
  });
}

export interface LaunchedApp {
  app: ElectronApplication;
  window: Page;
  /** The app's profile (userData); pass it to the next launch to test persistence. */
  userDataDirectory: string;
  /** Console errors, page errors and CSP violations seen so far. */
  errors: string[];
  /** Closes the app and deletes its profile unless the caller provided it. Fails on an uncaught error of main left in `errors`. */
  close: () => Promise<void>;
}

export interface LaunchOptions {
  /** Reuse a profile from an earlier launch instead of a fresh throwaway one. */
  userDataDirectory?: string;
  /** Extra Chromium/V8 switches, e.g. --js-flags=--expose-gc for memory measurements. */
  extraSwitches?: string[];
  /** Extra environment of the app process. */
  extraEnv?: Record<string, string>;
  /** Show the window on the user's screen. Only for opt-in checks that need the real pointer. */
  realWindow?: boolean;
  /** Contents of the package store's .npmrc, e.g. `registry=` of a local test registry. */
  npmrc?: string;
  /** The executable of a packaged app to launch instead of the built one (e2e/packaged.spec.ts). */
  executablePath?: string;
}

export async function launchApp(options: LaunchOptions = {}): Promise<LaunchedApp> {
  // ELECTRON_RUN_AS_NODE leaks in from tools that run Electron as Node; the app must start as Electron.
  // pnpm hands npm_config_* to the test process; npm settings would take them over the profile's .npmrc.
  const env = Object.fromEntries(
    Object.entries(process.env).filter(
      (entry): entry is [string, string] => entry[1] !== undefined && entry[0] !== 'ELECTRON_RUN_AS_NODE' && !entry[0].toLowerCase().startsWith('npm_config_'),
    ),
  );
  // Each launch gets its own profile, so tests never touch the user's data.
  const ownsProfile = options.userDataDirectory === undefined;
  const userDataDirectory = options.userDataDirectory ?? mkdtempSync(path.join(os.tmpdir(), 'iskorka-e2e-'));
  env.ISKORKA_USER_DATA_DIR = userDataDirectory;
  // An uncaught exception of main goes to stderr, not to a dialog on the user's screen.
  env.ISKORKA_ERRORS_TO_STDERR = '1';
  // Never the user's ~/.npmrc: its registry, tokens or proxy are not the test's.
  env.npm_config_userconfig = path.join(userDataDirectory, 'user.npmrc');
  // One build of the BEAM runner for the whole run, not one per profile (it is keyed by toolchain and sources).
  env.ISKORKA_BEAM_RUNNER_CACHE = BEAM_RUNNER_CACHE;
  if (options.npmrc !== undefined) {
    mkdirSync(path.join(userDataDirectory, 'package-store'), { recursive: true });
    writeFileSync(path.join(userDataDirectory, 'package-store', '.npmrc'), options.npmrc);
  }
  // Never show test windows over the user's desktop (transparent, inactive, click-through).
  // CI draws into a virtual display nobody sees, and there an inactive window
  // gets background-throttled to one frame per second, so CI shows it normally.
  if (!process.env.CI && !options.realWindow) env.ISKORKA_INVISIBLE_WINDOW = '1';
  // CI Linux runners have no usable GPU: the GPU process exits during init, so
  // nothing paints and screenshots fail. Software rendering avoids that.
  const chromiumSwitches = process.env.CI && process.platform === 'linux' ? ['--disable-gpu'] : [];
  // safeStorage must never touch the user's real keychain from a test (nor ask
  // for access to it); on Linux a test must not wait for a keyring daemon.
  if (process.platform === 'darwin') chromiumSwitches.push('--use-mock-keychain');
  if (process.platform === 'linux') chromiumSwitches.push('--password-store=basic');
  // No test reaches GitHub, a packaged app's included: no update checks unless
  // a test serves releases of its own (e2e/updates.spec.ts).
  env.ISKORKA_UPDATE_FEED = 'off';
  Object.assign(env, options.extraEnv);
  const switches = [...chromiumSwitches, ...(options.extraSwitches ?? [])];
  const app = await electron.launch(
    options.executablePath === undefined ? { args: [MAIN_ENTRY, ...switches], env } : { executablePath: options.executablePath, args: switches, env },
  );
  const errors: string[] = [];
  // Taken now: Playwright has no process to give once the app has quit by itself.
  const { stderr } = app.process();
  // Main's uncaught exceptions (main/index.ts prints them instead of a dialog).
  stderr?.on('data', (chunk: Buffer) => {
    for (const line of chunk.toString().split('\n')) if (line.startsWith(UNCAUGHT_MARK)) errors.push(line);
  });
  if (process.env.CI) {
    // In CI the app's own logs are the only clue when a window misbehaves.
    app.process().stdout?.on('data', (chunk: Buffer) => process.stdout.write(`[app] ${chunk}`));
    app.process().stderr?.on('data', (chunk: Buffer) => process.stderr.write(`[app] ${chunk}`));
  }
  const window = await app.firstWindow({ timeout: FIRST_WINDOW_TIMEOUT_MS }).catch((error: unknown) => {
    app.process().kill();
    throw new Error(`the app opened no window in ${FIRST_WINDOW_TIMEOUT_MS / 1000} s: its main may have failed to load`, { cause: error });
  });
  // The window is created hidden and shown on ready-to-show; screenshots of a
  // hidden window fail under xvfb, so wait until it is actually visible.
  await expect
    .poll(() => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.isVisible() ?? false), {
      timeout: WINDOW_VISIBLE_TIMEOUT_MS,
    })
    .toBe(true);
  // Guard: if invisibility ever breaks on macOS, fail instead of flashing windows at the user.
  if (process.platform === 'darwin' && !process.env.CI && !options.realWindow) {
    const state = await app.evaluate(({ BrowserWindow }) => {
      const appWindow = BrowserWindow.getAllWindows()[0];
      return { opacity: appWindow?.getOpacity(), focused: appWindow?.isFocused() };
    });
    expect(state).toEqual({ opacity: 0, focused: false });
  }
  window.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text());
  });
  window.on('pageerror', (error) => errors.push(error.message));
  // Every test gets a screenshot right after start and right before close.
  await test.info().attach('before', { body: await window.screenshot(), contentType: 'image/png' });
  const close = async (): Promise<void> => {
    if (!window.isClosed()) await test.info().attach('after', { body: await window.screenshot(), contentType: 'image/png' });
    // A test that leaves a file tab unsaved must not leave a real Save question on the screen.
    if (!window.isClosed()) {
      await app.evaluate(({ dialog }) => {
        dialog.showMessageBox = async () => ({ response: 1, checkboxChecked: false });
      });
    }
    const stderrEnded = endOf(stderr);
    await app.close();
    await stderrEnded;
    if (ownsProfile) rmSync(userDataDirectory, { recursive: true, force: true });
    // A test looks at `errors` before it closes the app; what main throws while it closes shows only here.
    expect(errors.filter((error) => error.startsWith(UNCAUGHT_MARK)), 'uncaught errors of main').toEqual([]);
  };
  return { app, window, userDataDirectory, errors, close };
}

/** Clicks an application menu item, as a user picking it from the menu bar would (Playwright cannot reach the native menu). */
export async function clickMenuItem(app: ElectronApplication, id: string): Promise<void> {
  await app.evaluate(({ Menu }, itemId) => Menu.getApplicationMenu()?.getMenuItemById(itemId)?.click(), id);
}

export type SettingsSection = 'general' | 'appearance' | 'run' | 'formatting' | 'keys' | 'elixir' | 'environment' | 'about';

/** Opens the settings from the application menu on one of their sections. */
export async function openSettings(app: ElectronApplication, window: Page, section: SettingsSection): Promise<void> {
  await clickMenuItem(app, 'open-settings');
  await expect(window.getByTestId('settings')).toBeVisible();
  await window.getByTestId(`settings-section-${section}`).click();
}

/**
 * The options of the environment picker (shared/drafts.ts, ENVIRONMENT_GROUPS):
 * a label of its own, or with its group where two groups have it (BEAM).
 */
export type EnvironmentOptionLabel = 'Node' | 'Browser' | 'Browser + Node' | 'JavaScript' | readonly ['Elixir' | 'Gleam', 'BEAM'];

/** Picks where a draft runs as a user does: opens the picker's list and clicks the option. */
export async function chooseEnvironment(window: Page, option: EnvironmentOptionLabel, testId = 'environment-picker'): Promise<void> {
  await window.getByTestId(testId).click();
  const list = window.getByTestId(`${testId}-list`);
  const [group, name] = typeof option === 'string' ? [null, option] : option;
  await (group ? list.getByRole('group', { name: group }) : list).getByRole('option', { name, exact: true }).click();
  await expect(list).toHaveCount(0);
}
