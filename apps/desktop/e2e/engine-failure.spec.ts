import { expect, test } from '@playwright/test';
import type { ElectronApplication, Page } from '@playwright/test';
import { chmodSync, existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { chooseEnvironment, launchApp } from './app.ts';
import type { LaunchedApp } from './app.ts';
import { BUILD_TIMEOUT_MS, elixirInstalled, outputLine, seedProfile } from './elixir.ts';

// A tab whose engine process does not start, or dies, says so and gets a new
// one the next time its code runs. It used to wait forever, without a word.

let launched: LaunchedApp | undefined;
let root: string | undefined;

test.afterEach(async () => {
  await launched?.close();
  launched = undefined;
  if (root) rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  root = undefined;
});

const runError = (window: Page) => window.getByTestId('run-error');
const mainLog = (app: LaunchedApp): string => readFileSync(path.join(app.userDataDirectory, 'logs', 'main.log'), 'utf8');

/** How many failures of this source main has logged. A process that cannot start may take seconds to end (Linux), and its tab still shows the failure before it. */
const loggedFailures = (app: LaunchedApp, source: 'engine:connect' | 'gleam:compiler'): number =>
  existsSync(path.join(app.userDataDirectory, 'logs', 'main.log')) ? mainLog(app).split(`Z ${source} Iskorka`).length - 1 : 0;
const FAILURE_TIMEOUT_MS = 15_000;

async function replaceCode(window: Page, code: string): Promise<void> {
  await window.getByTestId('code-editor').locator('.view-lines').click();
  await window.keyboard.press('ControlOrMeta+A');
  await window.keyboard.type(code);
}

interface ForkProbe {
  realFork?: typeof Electron.utilityProcess.fork;
  forks?: number;
}

/** Processes of this service start in a folder that is not there, so they end before they run; the others start as usual. */
const breakForks = (app: ElectronApplication, serviceName: string): Promise<void> =>
  app.evaluate(({ utilityProcess }, name) => {
    const probe = globalThis as ForkProbe;
    const real = utilityProcess.fork.bind(utilityProcess);
    probe.realFork = real;
    probe.forks = 0;
    utilityProcess.fork = (modulePath, args, options) => {
      if (options?.serviceName !== name) return real(modulePath, args, options);
      probe.forks = (probe.forks ?? 0) + 1;
      return real(modulePath, args, { ...options, cwd: `${process.cwd()}/no-such-folder-${Date.now()}` });
    };
  }, serviceName);

const mendForks = (app: ElectronApplication): Promise<void> =>
  app.evaluate(({ utilityProcess }) => {
    const { realFork } = globalThis as ForkProbe;
    if (realFork) utilityProcess.fork = realFork;
  });

const forkCount = (app: ElectronApplication): Promise<number | undefined> => app.evaluate(() => (globalThis as ForkProbe).forks);

test('should say why the engine did not start when main cannot make the folder of the tab, and start it on the next run', async ({}, testInfo) => {
  const seeded = seedProfile('1 + 2');
  root = seeded.root;
  // A file where the tabs' folders go.
  const drafts = path.join(seeded.profile, 'drafts');
  writeFileSync(drafts, '');
  launched = await launchApp({ userDataDirectory: seeded.profile });
  const { window, errors } = launched;

  await expect(runError(window)).toContainText('EngineNotStarted: The engine of this tab did not start: ');
  await expect(runError(window)).toContainText('Run the code again to retry.');
  await testInfo.attach('engine not started', { body: await window.screenshot(), contentType: 'image/png' });
  // The tab says it, so the window has no line of its own; the log has the cause.
  await expect(window.getByTestId('main-error-notice')).toHaveCount(0);
  expect(mainLog(launched)).toMatch(/engine:connect Iskorka [\s\S]*mkdir/);

  rmSync(drafts);
  await replaceCode(window, '40 + 2');
  await expect(outputLine(window, 1)).toHaveText('42');
  await expect(runError(window)).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('should name the working folder when the engine cannot open it', async () => {
  test.skip(process.platform === 'win32', 'chmod does not lock a folder on Windows');
  test.skip(process.getuid?.() === 0, 'root opens any folder');
  const seeded = seedProfile('1 + 2');
  root = seeded.root;
  const draft = { id: 'draft', code: '1 + 2', workingDirectory: seeded.project };
  writeFileSync(path.join(seeded.profile, 'drafts.json'), JSON.stringify({ open: [draft], activeId: 'draft', closed: [] }));
  chmodSync(seeded.project, 0o000);
  try {
    launched = await launchApp({ userDataDirectory: seeded.profile });
    await expect(runError(launched.window)).toContainText(`the working folder ${seeded.project} cannot be opened`);
  } finally {
    chmodSync(seeded.project, 0o700);
  }
  await launched.window.getByTestId('run-button').click();
  await expect(outputLine(launched.window, 1)).toHaveText('3');
  expect(launched.errors).toEqual([]);
});

for (const { label, from, serviceName, beam } of [
  { label: 'Node', from: 'browser', serviceName: 'iskorka-engine-js', beam: false },
  { label: 'Browser', from: 'node', serviceName: 'iskorka-engine-js', beam: false },
  { label: 'JavaScript', from: 'node', serviceName: 'iskorka-engine-gleam', beam: false },
  { label: ['Elixir', 'BEAM'], from: 'node', serviceName: 'iskorka-engine-beam', beam: true },
  { label: ['Gleam', 'BEAM'], from: 'node', serviceName: 'iskorka-engine-gleam-beam', beam: true },
] as const) {
  test(`should try once per run to start the engine of a tab switched to ${String(label)}, until it starts`, async () => {
    test.skip(beam && !elixirInstalled(), 'needs Elixir');
    if (beam) test.setTimeout(BUILD_TIMEOUT_MS + 60_000);
    const seeded = seedProfile('40 + 2', { environment: from });
    root = seeded.root;
    launched = await launchApp({ userDataDirectory: seeded.profile });
    const { app, window, errors } = launched;
    await expect(outputLine(window, 1)).toHaveText('42');
    await breakForks(app, serviceName);

    await chooseEnvironment(window, label);
    await expect(runError(window)).toContainText('EngineNotStarted: ', { timeout: FAILURE_TIMEOUT_MS });
    await window.waitForTimeout(1000);
    expect(await forkCount(app)).toBe(1);
    await window.getByTestId('run-button').click();
    await expect.poll(() => forkCount(app)).toBe(2);
    await expect.poll(() => loggedFailures(launched as LaunchedApp, 'engine:connect'), { timeout: FAILURE_TIMEOUT_MS }).toBe(2);
    await expect(runError(window)).toContainText('EngineNotStarted: ');

    await mendForks(app);
    await window.getByTestId('run-button').click();
    await expect(outputLine(window, 1)).toHaveText('42', { timeout: BUILD_TIMEOUT_MS });
    await expect(runError(window)).toHaveCount(0);
    expect(errors).toEqual([]);
  });
}

test('should end an engine that cannot be given its settings, say why, and start another on the next run', async () => {
  const seeded = seedProfile('40 + 2', { environment: 'browser' });
  root = seeded.root;
  launched = await launchApp({ userDataDirectory: seeded.profile });
  const { app, window, errors } = launched;
  await expect(outputLine(window, 1)).toHaveText('42');
  await app.evaluate(({ utilityProcess }) => {
    const probe = globalThis as ForkProbe;
    const real = utilityProcess.fork.bind(utilityProcess);
    probe.realFork = real;
    utilityProcess.fork = (modulePath, args, options) => {
      const host = real(modulePath, args, options);
      host.postMessage = () => {
        throw new Error('the settings were refused.');
      };
      return host;
    };
  });
  await chooseEnvironment(window, 'Node');
  await expect(runError(window)).toContainText('EngineNotStarted: The engine of this tab did not start: the settings were refused. Run');
  // Not left running without a tab.
  await expect.poll(() => app.evaluate(({ app: electronApp }) => electronApp.getAppMetrics().filter((metric) => metric.name === 'iskorka-engine-js').length)).toBe(0);

  await mendForks(app);
  await window.getByTestId('run-button').click();
  await expect(outputLine(window, 1)).toHaveText('42');
  expect(errors).toEqual([]);
});

test('should say nothing in an empty tab, and start its engine once there is code', async () => {
  const seeded = seedProfile('', { environment: 'browser' });
  root = seeded.root;
  launched = await launchApp({ userDataDirectory: seeded.profile });
  const { app, window, errors } = launched;
  await breakForks(app, 'iskorka-engine-js');
  await chooseEnvironment(window, 'Node');
  await expect.poll(() => loggedFailures(launched as LaunchedApp, 'engine:connect'), { timeout: FAILURE_TIMEOUT_MS }).toBe(1);
  await window.waitForTimeout(300);
  await expect(runError(window)).toHaveCount(0);

  await mendForks(app);
  await replaceCode(window, '40 + 2');
  await expect(outputLine(window, 1)).toHaveText('42');
  expect(errors).toEqual([]);
});

/** Ends its own engine process, as a crash in a native addon does. */
const DIE = "process.kill(process.pid, 'SIGKILL')";

test('should end the run when its engine dies in the middle, keep what it showed, and start another on the next run', async ({}, testInfo) => {
  const seeded = seedProfile(`1 + 2\nawait new Promise((resolve) => setTimeout(resolve, 1500))\n${DIE}`);
  root = seeded.root;
  launched = await launchApp({ userDataDirectory: seeded.profile });
  const { window, errors } = launched;
  await expect(window.getByTestId('run-pill')).toHaveAttribute('data-state', 'running');
  await expect(outputLine(window, 1)).toHaveText('3');

  await expect(runError(window)).toContainText('EngineStopped: The engine of this tab stopped unexpectedly: its process ended');
  await expect(window.getByTestId('run-pill')).toHaveCount(0);
  await expect(outputLine(window, 1)).toHaveText('3');
  await testInfo.attach('engine stopped', { body: await window.screenshot(), contentType: 'image/png' });
  await expect(window.getByTestId('main-error-notice')).toHaveCount(0);

  await replaceCode(window, '40 + 2');
  await expect(outputLine(window, 1)).toHaveText('42');
  await expect(runError(window)).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('should say so when the engine dies after the run has ended, and that its values are gone', async () => {
  const seeded = seedProfile(`({ deep: { deeper: { deepest: { value: [1, 2, { three: 3 }] } } } })\nsetTimeout(() => ${DIE}, 1500)`);
  root = seeded.root;
  launched = await launchApp({ userDataDirectory: seeded.profile });
  const { window, errors } = launched;
  await expect(outputLine(window, 1)).toContainText('deep');
  await expect(runError(window)).toContainText('EngineStopped: ');
  await expect(outputLine(window, 1)).toContainText('deep');

  // The inspected value lived in the engine: opening it past its preview says it is gone.
  await outputLine(window, 1).getByTestId('entry').click();
  const inspector = window.getByTestId('value-inspector');
  for (const name of ['deep', 'deeper', 'deepest']) {
    await inspector.locator(`[data-testid="value-node"][data-name="${name}: "]`).first().getByTestId('value-node-toggle').first().click();
    if ((await inspector.getByTestId('value-node-message').count()) > 0) break;
  }
  await expect(inspector.getByTestId('value-node-message')).toContainText('its engine stopped');
  expect(errors).toEqual([]);
});

test('should take no engine that main ended for a failure: another environment, a closed tab, a quit', async () => {
  const seeded = seedProfile('40 + 2', { moreDrafts: [{ id: 'other', code: '1 + 2' }] });
  root = seeded.root;
  launched = await launchApp({ userDataDirectory: seeded.profile });
  const { window, errors } = launched;
  await expect(outputLine(window, 1)).toHaveText('42');
  // Last a Gleam tab: at the quit the app's Gleam compiler still runs.
  for (const environment of ['Browser', 'Node', 'JavaScript'] as const) {
    await chooseEnvironment(window, environment);
    await expect(outputLine(window, 1)).toHaveText('42');
    await expect(runError(window)).toHaveCount(0);
  }
  await window.getByTestId('draft-tab').nth(1).click();
  await window.locator('[data-testid="draft-tab"][data-active="true"]').getByTestId('close-draft').click();
  await expect(window.getByTestId('draft-tab')).toHaveCount(1);
  await expect(runError(window)).toHaveCount(0);
  expect(errors).toEqual([]);
  await launched.close();
  launched = undefined;
  expect(existsSync(path.join(seeded.profile, 'logs', 'main.log'))).toBe(false);
});

const GLEAM_COMPILER = 'iskorka-gleam-compiler';

/** Ends the app's Gleam compiler, as a crash would. */
const killGleamCompiler = (app: ElectronApplication): Promise<void> =>
  app.evaluate(({ app: electronApp }, name) => {
    const compiler = electronApp.getAppMetrics().find((metric) => metric.name === name);
    if (!compiler) throw new Error('no Gleam compiler runs');
    process.kill(compiler.pid, 'SIGKILL');
  }, GLEAM_COMPILER);

test('should bring a Gleam compiler that worked back by itself', async () => {
  const seeded = seedProfile('40 + 2', { environment: 'gleam-js' });
  root = seeded.root;
  launched = await launchApp({ userDataDirectory: seeded.profile });
  const { app, window, errors } = launched;
  await expect(outputLine(window, 1)).toHaveText('42', { timeout: 15_000 });
  await killGleamCompiler(app);
  await expect.poll(() => app.evaluate(({ app: electronApp }, name) => electronApp.getAppMetrics().filter((metric) => metric.name === name).length, GLEAM_COMPILER)).toBe(1);
  await replaceCode(window, '40 + 3');
  await expect(outputLine(window, 1)).toHaveText('43');
  expect(errors).toEqual([]);
});

for (const { label, beam } of [
  { label: 'JavaScript', beam: false },
  { label: ['Gleam', 'BEAM'], beam: true },
] as const) {
  test(`should try a Gleam compiler that cannot start once per run, and not call the code wrong (${String(label)})`, async ({}, testInfo) => {
    test.skip(beam && !elixirInstalled(), 'needs Elixir');
    if (beam) test.setTimeout(BUILD_TIMEOUT_MS + 60_000);
    const seeded = seedProfile('40 + 2');
    root = seeded.root;
    launched = await launchApp({ userDataDirectory: seeded.profile });
    const { app, window, errors } = launched;
    await expect(outputLine(window, 1)).toHaveText('42');
    await breakForks(app, GLEAM_COMPILER);

    await chooseEnvironment(window, label);
    await expect(runError(window)).toContainText('The Gleam compiler stopped before it answered', { timeout: BUILD_TIMEOUT_MS });
    const forks = (await forkCount(app)) ?? 0;
    expect(forks).toBeLessThanOrEqual(2);
    await expect.poll(() => loggedFailures(launched as LaunchedApp, 'gleam:compiler'), { timeout: FAILURE_TIMEOUT_MS }).toBe(forks);
    await window.waitForTimeout(1000);
    expect(await forkCount(app)).toBe(forks);
    await expect(window.getByTestId('run-pill')).toHaveCount(0);
    await testInfo.attach('gleam compiler stopped', { body: await window.screenshot(), contentType: 'image/png' });
    await window.getByTestId('run-button').click();
    await expect.poll(() => forkCount(app)).toBe(forks + 1);
    await expect.poll(() => loggedFailures(launched as LaunchedApp, 'gleam:compiler'), { timeout: FAILURE_TIMEOUT_MS }).toBe(forks + 1);
    await expect(runError(window)).toContainText('The Gleam compiler stopped before it answered');

    await mendForks(app);
    await window.getByTestId('run-button').click();
    await expect(outputLine(window, 1)).toHaveText('42', { timeout: BUILD_TIMEOUT_MS });
    await expect(runError(window)).toHaveCount(0);
    expect(errors).toEqual([]);
  });
}

test('should not take the end of the Gleam compiler at a quit for a failure', async () => {
  const seeded = seedProfile('40 + 2');
  root = seeded.root;
  launched = await launchApp({ userDataDirectory: seeded.profile });
  const { app, window, errors } = launched;
  // At a quit main may hear of the compiler's end before that of the engine that holds it. Here it always does.
  await app.evaluate(({ utilityProcess }) => {
    const real = utilityProcess.fork.bind(utilityProcess);
    utilityProcess.fork = (modulePath, args, options) => {
      const host = real(modulePath, args, options);
      if (options?.serviceName !== 'iskorka-engine-gleam') return host;
      const once = host.once.bind(host) as (event: string, listener: (code: number) => void) => typeof host;
      host.once = ((event: string, listener: (code: number) => void) =>
        once(event, event === 'exit' ? (code) => void setTimeout(() => listener(code), 1000) : listener)) as typeof host.once;
      return host;
    };
  });
  await chooseEnvironment(window, 'JavaScript');
  await expect(outputLine(window, 1)).toHaveText('42', { timeout: 15_000 });

  // What main does at a quit, without the quit; the system ends the compiler meanwhile.
  await app.evaluate(async ({ app: electronApp }, name) => {
    const compiler = electronApp.getAppMetrics().find((metric) => metric.name === name);
    if (!compiler) throw new Error('no Gleam compiler runs');
    electronApp.emit('will-quit', { preventDefault: () => undefined });
    try {
      process.kill(compiler.pid, 'SIGKILL');
    } catch {
      // Main ended it already.
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }, GLEAM_COMPILER);
  expect(existsSync(path.join(seeded.profile, 'logs', 'main.log'))).toBe(false);
  expect(await app.evaluate(({ app: electronApp }, name) => electronApp.getAppMetrics().filter((metric) => metric.name === name).length, GLEAM_COMPILER)).toBe(0);
  expect(errors).toEqual([]);
});
