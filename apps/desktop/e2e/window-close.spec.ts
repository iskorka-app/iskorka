import { expect, test } from '@playwright/test';
import type { ElectronApplication } from '@playwright/test';
import { existsSync, rmSync } from 'node:fs';
import path from 'node:path';

import { launchApp } from './app.ts';
import type { LaunchedApp } from './app.ts';
import { outputLine, seedProfile } from './elixir.ts';

// When main hears that a window is gone, the page of a Browser tab may be gone
// too (Linux, Windows, or a page that closed itself), or only the window's own
// (macOS). Main used to ask one or the other for the keyboard, threw, and left
// the engines of the window's other tabs running.

let launched: LaunchedApp | undefined;
let root: string | undefined;

test.afterEach(async () => {
  await launched?.close();
  launched = undefined;
  if (root) rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  root = undefined;
});

const engineCount = (app: ElectronApplication): Promise<number> =>
  app.evaluate(({ app: electronApp }) => electronApp.getAppMetrics().filter((metric) => metric.name === 'iskorka-engine-js').length);

const pagesShown = (app: ElectronApplication): Promise<number> =>
  app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.contentView.children.length ?? 0);

/** Without its last window the app stays, as it does on macOS. */
const keepAppWithoutWindows = (app: ElectronApplication): Promise<void> =>
  app.evaluate(({ app: electronApp }) => {
    electronApp.removeAllListeners('window-all-closed');
    electronApp.on('window-all-closed', () => undefined);
  });

/** The keyboard goes to the page, as after a click in it; an invisible window never has it. */
const giveKeyboardToPage = (app: ElectronApplication): Promise<void> =>
  app.evaluate(({ webContents }) => {
    const page = webContents.getAllWebContents().find((contents) => contents.getURL().startsWith('runner://'));
    if (!page) throw new Error('no page of the Browser draft');
    page.isFocused = () => true;
  });

const pageCount = (app: ElectronApplication): Promise<number> =>
  app.evaluate(({ webContents }) => webContents.getAllWebContents().filter((contents) => contents.getURL().startsWith('runner://')).length);

for (const { name, code, before } of [
  { name: 'is shown', code: '40 + 2', before: async () => undefined },
  { name: 'has the keyboard', code: '40 + 2', before: giveKeyboardToPage },
  {
    name: 'closed itself',
    code: '40 + 2\nsetTimeout(() => close.call(top), 300)',
    before: async (app: ElectronApplication) => expect.poll(() => pageCount(app)).toBe(0),
  },
]) {
  test(`should end the engines of all tabs with their window when the page of one ${name}`, async () => {
    // Engines start in the order of the tabs: an error on the page of the first would spare the engine of the second.
    const seeded = seedProfile(code, { environment: 'browser', moreDrafts: [{ id: 'other', code: '1 + 2' }] });
    root = seeded.root;
    launched = await launchApp({ userDataDirectory: seeded.profile });
    const { app, window, errors } = launched;
    await keepAppWithoutWindows(app);
    await expect(outputLine(window, 1)).toHaveText('42');
    await expect.poll(() => pagesShown(app)).toBe(1);
    await expect.poll(() => engineCount(app)).toBe(2);
    await before(app);

    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.close());
    await expect.poll(() => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)).toBe(0);
    await expect.poll(() => engineCount(app)).toBe(0);

    const reopening = app.waitForEvent('window');
    await app.evaluate(({ app: electronApp }) => void electronApp.emit('activate'));
    const reopened = await reopening;
    await expect(outputLine(reopened, 1)).toHaveText('42');
    await expect(reopened.getByTestId('main-error-notice')).toHaveCount(0);
    expect(errors).toEqual([]);
    expect(existsSync(path.join(seeded.profile, 'logs', 'main.log'))).toBe(false);
  });
}

test('should quit without an error of main while a tab shows a page', async () => {
  const seeded = seedProfile('40 + 2', { environment: 'browser' });
  root = seeded.root;
  launched = await launchApp({ userDataDirectory: seeded.profile });
  const { app, window } = launched;
  await expect(outputLine(window, 1)).toHaveText('42');
  await expect.poll(() => pagesShown(app)).toBe(1);

  await launched.close();
  launched = undefined;
  expect(existsSync(path.join(seeded.profile, 'logs', 'main.log'))).toBe(false);
});
