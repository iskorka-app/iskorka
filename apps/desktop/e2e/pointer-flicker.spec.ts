import { expect, test } from '@playwright/test';
import { execFile } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import { launchApp } from './app.ts';
import type { LaunchedApp, LaunchOptions } from './app.ts';

// macOS 26 flickers every cursor but the arrow back to the arrow on each mouse
// move in Electron windows (electron/electron#54817). The page keeps its
// CSS cursor, so only the window server shows the bug: these tests move the
// real pointer over a visible window and read the system cursor.
// They take over the user's pointer for a few seconds, so they run only when
// asked: ISKORKA_REAL_MOUSE=1 pnpm test:e2e pointer-flicker

const PROBE = fileURLToPath(new URL('./support/cursor-probe.swift', import.meta.url));
const PROBE_TIMEOUT_MS = 60_000;
const SWEEP_DURATION_MS = 3000;
/** Darwin 25 is macOS 26, the first with the bug. */
const FIRST_FLICKERING_DARWIN = 25;
/** Far fewer changes than the flicker makes in a sweep (hundreds), far more than noise. */
const FLICKER_CHANGES = 20;

const execFileAsync = promisify(execFile);

test.skip(process.env.ISKORKA_REAL_MOUSE !== '1' || process.platform !== 'darwin', 'moves the real pointer: macOS with ISKORKA_REAL_MOUSE=1 only');

let launched: LaunchedApp | undefined;
let profile: string | undefined;

test.afterEach(async () => {
  await launched?.close();
  launched = undefined;
  if (profile) rmSync(profile, { recursive: true, force: true });
  profile = undefined;
});

const CODE = [
  "const user = { name: 'Ann', age: 30, city: 'Lisbon', languages: ['pt', 'en'] }",
  "const greeting = `Hello, ${user.name} from ${user.city}, you speak ${user.languages.length} languages`",
  'greeting.length',
].join('\n');

interface ProbeReport {
  samples: number;
  moves: number;
  kinds: Record<string, number>;
  changes: number;
  timeline: { ms: number; cursor: string }[];
}

/** Moves the real pointer back and forth along the second line of code and reports the system cursors seen. */
async function sweepOverCode(options: LaunchOptions): Promise<ProbeReport> {
  profile = mkdtempSync(path.join(os.tmpdir(), 'iskorka-e2e-pointer-'));
  writeFileSync(path.join(profile, 'drafts.json'), JSON.stringify({ open: [{ id: 'sample', code: CODE }], activeId: 'sample', closed: [] }));
  launched = await launchApp({ ...options, userDataDirectory: profile, realWindow: true });
  const { app, window } = launched;
  await expect(window.locator('[data-testid="output-line"][data-line="3"]')).toBeVisible();
  const lines = window.getByTestId('code-editor').locator('.view-lines');
  const box = await lines.boundingBox();
  if (!box) throw new Error('the editor has no box');
  const lineHeight = await lines.locator('.view-line').first().evaluate((line) => line.getBoundingClientRect().height);
  // On top and active, as when the user reads code in it.
  const content = await app.evaluate(({ app: electronApp, BrowserWindow }) => {
    const appWindow = BrowserWindow.getAllWindows()[0];
    if (!appWindow) throw new Error('no window');
    appWindow.setAlwaysOnTop(true);
    electronApp.focus({ steal: true });
    appWindow.focus();
    return appWindow.getContentBounds();
  });
  const y = Math.round(content.y + box.y + lineHeight * 1.5);
  const fromX = Math.round(content.x + box.x + 16);
  const toX = Math.round(content.x + box.x + Math.min(box.width - 16, 360));
  const { stdout } = await execFileAsync('swift', [PROBE, '--from', `${fromX},${y}`, '--to', `${toX},${y}`, '--duration-ms', String(SWEEP_DURATION_MS)], {
    timeout: PROBE_TIMEOUT_MS,
  });
  const report = JSON.parse(stdout) as ProbeReport;
  await test.info().attach('cursor probe', { body: JSON.stringify(report, null, 2), contentType: 'application/json' });
  console.log(`cursor probe: ${report.changes} changes in ${report.moves} moves, ${JSON.stringify(report.kinds)}`);
  return report;
}

test('should keep one system cursor while the pointer moves over code', async () => {
  const report = await sweepOverCode({});
  expect(report.moves).toBeGreaterThan(100);
  expect(Object.keys(report.kinds)).toHaveLength(1);
  expect(report.changes).toBe(0);
});

// A canary: when this fails, an Electron update has fixed #54817, and the
// arrow-only cursor (ISKORKA_ARROW_CURSOR) can go.
test('should still flicker with the arrow-only cursor off while Electron bug 54817 is open', async () => {
  test.skip(Number(os.release().split('.')[0]) < FIRST_FLICKERING_DARWIN, 'the bug is on macOS 26 and later');
  const report = await sweepOverCode({ extraEnv: { ISKORKA_ARROW_CURSOR: '0' } });
  expect(report.changes).toBeGreaterThan(FLICKER_CHANGES);
});
