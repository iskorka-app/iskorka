import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { launchApp } from './app.ts';
import type { LaunchedApp } from './app.ts';

let launched: LaunchedApp | undefined;
let profile: string | undefined;

test.afterEach(async () => {
  await launched?.close();
  launched = undefined;
  if (profile) rmSync(profile, { recursive: true, force: true });
  profile = undefined;
});

/** Two open drafts and one closed, so the drafts panel has something to find. */
function seedProfile(): string {
  profile = mkdtempSync(path.join(os.tmpdir(), 'iskorka-e2e-activity-'));
  const drafts = {
    open: [
      { id: 'prices', code: 'const total = 2 + 3\ntotal' },
      { id: 'names', code: "const greeting = 'hello'\ngreeting.toUpperCase()" },
    ],
    activeId: 'prices',
    closed: [{ id: 'old', code: "'brought back'" }],
  };
  writeFileSync(path.join(profile, 'drafts.json'), JSON.stringify(drafts));
  return profile;
}

const runButton = (window: Page) => window.getByTestId('run-button');
const outputLine = (window: Page, line: number) => window.locator(`[data-testid="output-line"][data-line="${line}"]`);
const activeTab = (window: Page) => window.locator('[data-testid="draft-tab"][data-active="true"]');

test('should stop and run the draft again from the activity bar, with the status on its tab', async ({}, testInfo) => {
  // Without the loop guard, which ends such a run by itself after a second: a slow machine gets to Stop later than that.
  profile = mkdtempSync(path.join(os.tmpdir(), 'iskorka-e2e-activity-'));
  writeFileSync(path.join(profile, 'settings.json'), JSON.stringify({ version: 2, loopGuardMode: 'off' }));
  launched = await launchApp({ userDataDirectory: profile });
  const { window, errors } = launched;
  await window.getByTestId('code-editor').locator('.view-lines').click();
  await window.keyboard.type('for(;;){}');
  await expect(runButton(window)).toHaveAttribute('data-status', 'running');
  await expect(runButton(window)).toHaveAccessibleName('Stop');
  await expect(activeTab(window)).toHaveAttribute('data-status', 'running');
  await testInfo.attach('running', { body: await window.screenshot(), contentType: 'image/png' });

  await runButton(window).click();
  await expect(runButton(window)).toHaveAttribute('data-status', 'stopped');
  await expect(runButton(window)).toHaveAccessibleName('Run');

  await runButton(window).click();
  await expect(runButton(window)).toHaveAttribute('data-status', 'running');
  await expect(runButton(window)).toHaveAccessibleName('Stop');
  await runButton(window).click();
  await expect(runButton(window)).toHaveAttribute('data-status', 'stopped');
  expect(errors).toEqual([]);
});

test('should find a draft by its code and bring a closed one back from the drafts panel', async ({}, testInfo) => {
  launched = await launchApp({ userDataDirectory: seedProfile() });
  const { window, errors } = launched;
  await expect(outputLine(window, 2)).toHaveText('5');

  await window.getByTestId('activity-drafts').click();
  await expect(window.getByTestId('activity-drafts')).toHaveAttribute('aria-pressed', 'true');
  const openItems = window.getByTestId('drafts-open-item');
  await expect(openItems).toHaveCount(2);
  await expect(window.getByTestId('drafts-closed-item')).toHaveCount(1);

  // A word from the second line of a draft, not from its title.
  await window.getByTestId('drafts-search').fill('toUpperCase');
  await expect(openItems).toHaveCount(1);
  await expect(window.getByTestId('drafts-closed-item')).toHaveCount(0);
  await testInfo.attach('search', { body: await window.screenshot(), contentType: 'image/png' });
  await openItems.first().getByRole('button', { name: "const greeting = 'hello'" }).click();
  await expect(activeTab(window)).toContainText("const greeting = 'hello'");
  await expect(outputLine(window, 2)).toHaveText('HELLO');

  await window.getByTestId('drafts-search').fill('');
  await window.getByTestId('drafts-closed-item').click();
  await expect(window.getByTestId('draft-tab')).toHaveCount(3);
  await expect(activeTab(window)).toContainText("'brought back'");
  await expect(window.getByTestId('drafts-closed-item')).toHaveCount(0);
  await expect(openItems).toHaveCount(3);

  await window.getByTestId('activity-drafts').click();
  await expect(window.getByTestId('drafts-panel')).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('should add an environment variable from its side panel and use it in the next run', async () => {
  launched = await launchApp();
  const { window, errors } = launched;
  await window.getByTestId('activity-environment').click();
  const panel = window.getByTestId('environment-panel');
  await panel.getByTestId('environment-new-name').fill('GREETING');
  await panel.getByTestId('environment-new-value').fill('from the panel');
  await panel.getByTestId('environment-add').click();
  await expect(panel.getByTestId('environment-variable')).toHaveCount(1);

  await window.getByTestId('code-editor').locator('.view-lines').click();
  await window.keyboard.type('process.env.GREETING');
  await expect(outputLine(window, 1)).toHaveText('from the panel');
  expect(errors).toEqual([]);
});

type PopupProbe = typeof globalThis & { menuPopups?: Array<{ x?: number; y?: number }> };

test('should open the application menu from the activity bar where the frameless window hides the menu bar', async () => {
  launched = await launchApp();
  const { app, window, errors } = launched;
  if (process.platform === 'darwin') {
    // macOS keeps its menu bar at the top of the screen.
    await expect(window.getByTestId('activity-menu')).toHaveCount(0);
    return;
  }
  await app.evaluate(({ Menu }) => {
    const menu = Menu.getApplicationMenu();
    if (!menu) throw new Error('the app has no menu');
    const probe = globalThis as PopupProbe;
    probe.menuPopups = [];
    menu.popup = (options) => probe.menuPopups?.push({ x: options?.x, y: options?.y });
  });
  await window.getByTestId('activity-menu').click();
  // The click reaches main over IPC, a moment later.
  await expect.poll(() => app.evaluate(() => (globalThis as PopupProbe).menuPopups?.length ?? 0)).toBe(1);
  const [popup] = await app.evaluate(() => (globalThis as PopupProbe).menuPopups ?? []);
  expect(popup?.x).toBeGreaterThan(0);
  expect(errors).toEqual([]);
});
