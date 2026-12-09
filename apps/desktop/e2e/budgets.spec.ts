import { expect, test } from '@playwright/test';
import type { Page, TestInfo } from '@playwright/test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';

import { launchApp } from './app.ts';
import type { LaunchedApp } from './app.ts';

// The app's latency budgets. The strict numbers are the local target on the
// development Mac; CI runners are slower and shared, so there the bounds only
// catch a real regression.
const STRICT = !process.env.CI;
const BUDGETS = {
  debounceToRenderMs: STRICT ? 100 : 500,
  startupToFirstResultMs: STRICT ? 3000 : 15_000,
  floodToCompletionMs: STRICT ? 2000 : 10_000,
};
/** Must match AUTO_RUN_DEBOUNCE_MS in the renderer. */
const AUTO_RUN_DEBOUNCE_MS = 150;
const LATENCY_SAMPLES = 10;

let launched: LaunchedApp | undefined;
let profile: string | undefined;

test.afterEach(async () => {
  await launched?.close();
  launched = undefined;
  if (profile) rmSync(profile, { recursive: true, force: true });
  profile = undefined;
});

interface BenchState {
  lastKeyAt: number;
  renderedAt: number;
  expectedText: string;
}
type BenchWindow = Window & { __bench?: BenchState };

function report(testInfo: TestInfo, name: string, value: number, budget: number): void {
  testInfo.annotations.push({ type: name, description: `${value.toFixed(1)} ms (budget ${budget} ms)` });
  console.info(JSON.stringify({ bench: name, valueMs: Number(value.toFixed(1)), budgetMs: budget, strict: STRICT }));
}

// Read-only probes in the page: when the last key went down and when the
// expected text appeared on output line 1, both on the page's own clock.
async function installLatencyProbe(page: Page): Promise<void> {
  await page.evaluate(() => {
    const bench: BenchState = { lastKeyAt: 0, renderedAt: 0, expectedText: '' };
    (globalThis as unknown as BenchWindow).__bench = bench;
    window.addEventListener('keydown', () => (bench.lastKeyAt = performance.now()), { capture: true });
    new MutationObserver(() => {
      const line = document.querySelector('[data-testid="output-line"][data-line="1"]');
      if (bench.renderedAt === 0 && bench.expectedText && line?.textContent === bench.expectedText) bench.renderedAt = performance.now();
    }).observe(document.body, { subtree: true, childList: true, characterData: true });
  });
}

async function measureEditToRender(page: Page, code: string, expectedText: string): Promise<number> {
  await page.evaluate((expected) => {
    const bench = (globalThis as unknown as BenchWindow).__bench as BenchState;
    bench.renderedAt = 0;
    bench.expectedText = expected;
  }, expectedText);
  await page.keyboard.press('ControlOrMeta+A');
  await page.keyboard.type(code);
  await expect.poll(() => page.evaluate(() => (globalThis as unknown as BenchWindow).__bench?.renderedAt ?? 0)).toBeGreaterThan(0);
  return page.evaluate((debounce) => {
    const bench = (globalThis as unknown as BenchWindow).__bench as BenchState;
    return bench.renderedAt - bench.lastKeyAt - debounce;
  }, AUTO_RUN_DEBOUNCE_MS);
}

test('budget: from the end of the debounce to the value on screen', async ({}, testInfo) => {
  launched = await launchApp();
  const { window } = launched;
  await window.getByTestId('code-editor').locator('.view-lines').click();
  await installLatencyProbe(window);
  await measureEditToRender(window, '1 + 1', '2'); // warm-up: first run in a fresh host

  const samples: number[] = [];
  for (let sample = 1; sample <= LATENCY_SAMPLES; sample += 1) {
    samples.push(await measureEditToRender(window, `${sample} + 1000`, String(sample + 1000)));
  }
  const sorted = [...samples].sort((a, b) => a - b);
  report(testInfo, 'debounce-to-render median', sorted[Math.floor(sorted.length / 2)] ?? 0, BUDGETS.debounceToRenderMs);
  report(testInfo, 'debounce-to-render max', sorted.at(-1) ?? 0, BUDGETS.debounceToRenderMs);
  expect(sorted.at(-1)).toBeLessThanOrEqual(BUDGETS.debounceToRenderMs);
});

test('budget: from app start to the first result of a restored draft', async ({}, testInfo) => {
  profile = mkdtempSync(path.join(os.tmpdir(), 'iskorka-bench-'));
  const draftId = 'bench-draft';
  writeFileSync(path.join(profile, 'drafts.json'), JSON.stringify({ open: [{ id: draftId, code: '1 + 2' }], activeId: draftId, closed: [] }));

  const startedAt = performance.now();
  launched = await launchApp({ userDataDirectory: profile });
  await expect(launched.window.locator('[data-testid="output-line"][data-line="1"]')).toHaveText('3', { timeout: BUDGETS.startupToFirstResultMs * 2 });
  const elapsed = performance.now() - startedAt;
  report(testInfo, 'startup-to-first-result', elapsed, BUDGETS.startupToFirstResultMs);
  expect(elapsed).toBeLessThanOrEqual(BUDGETS.startupToFirstResultMs);
});

test('budget: a million console.log calls from the end of the debounce to completion', async ({}, testInfo) => {
  launched = await launchApp();
  const { window } = launched;
  await window.getByTestId('code-editor').locator('.view-lines').click();
  await window.keyboard.type('for (let i = 0; i < 1e6; i++) console.log(i)');
  const typedAt = performance.now();
  await expect(window.getByTestId('run-button')).toHaveAttribute('data-status', 'completed', { timeout: BUDGETS.floodToCompletionMs * 2 });
  await expect(window.getByTestId('dropped-count')).toHaveText(/999000 not recorded/);
  const elapsed = performance.now() - typedAt - AUTO_RUN_DEBOUNCE_MS;
  report(testInfo, 'flood-to-completion', elapsed, BUDGETS.floodToCompletionMs);
  expect(elapsed).toBeLessThanOrEqual(BUDGETS.floodToCompletionMs);
});
