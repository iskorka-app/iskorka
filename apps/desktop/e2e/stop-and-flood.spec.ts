import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';

import { clickMenuItem, launchApp } from './app.ts';
import type { LaunchedApp } from './app.ts';

let launched: LaunchedApp | undefined;

test.afterEach(async () => {
  await launched?.close();
  launched = undefined;
});

type FrameProbeWindow = Window & { __maxFrameGapMs?: number };

const outputLine = (window: Page, line: number) => window.locator(`[data-testid="output-line"][data-line="${line}"]`);
const runStatus = (window: Page) => window.getByTestId('run-button');

async function typeIntoEditor(window: Page, text: string): Promise<void> {
  await window.getByTestId('code-editor').locator('.view-lines').click();
  await window.keyboard.type(text);
}

// Read-only measurement: the longest gap between animation frames, i.e. how
// long the window could not repaint.
async function startFrameGapProbe(page: Page): Promise<void> {
  await page.evaluate(() => {
    const probeWindow = globalThis as unknown as FrameProbeWindow;
    probeWindow.__maxFrameGapMs = 0;
    let last = performance.now();
    const tick = (now: number): void => {
      probeWindow.__maxFrameGapMs = Math.max(probeWindow.__maxFrameGapMs ?? 0, now - last);
      last = now;
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
}

test('should stop an endless loop and run the next code right away', async ({}, testInfo) => {
  launched = await launchApp();
  const { window, errors } = launched;
  await typeIntoEditor(window, 'for(;;){}');
  await expect(runStatus(window)).toHaveAttribute('data-status', 'running');

  // The loop runs in the engine host, so the editor keeps accepting input.
  await window.keyboard.press('Enter');
  await window.keyboard.type('// still typing');
  await expect(window.getByTestId('code-editor').locator('.view-lines')).toContainText('// still typing');
  await testInfo.attach('running', { body: await window.screenshot(), contentType: 'image/png' });

  // The button turns into Stop once the rerun has gone a moment.
  await expect(runStatus(window)).toHaveAccessibleName('Stop');
  await window.getByTestId('run-button').click();
  await expect(runStatus(window)).toHaveAttribute('data-status', 'stopped');

  await window.keyboard.press('ControlOrMeta+A');
  await window.keyboard.type('1 + 1');
  await expect(outputLine(window, 1)).toHaveText('2');
  expect(errors).toEqual([]);
});

test('should stop and run again from the Run menu', async () => {
  launched = await launchApp();
  const { app, window, errors } = launched;
  await typeIntoEditor(window, 'for(;;){}');
  await expect(runStatus(window)).toHaveAttribute('data-status', 'running');

  await clickMenuItem(app, 'stop');
  await expect(runStatus(window)).toHaveAttribute('data-status', 'stopped');
  await clickMenuItem(app, 'run');
  await expect(runStatus(window)).toHaveAttribute('data-status', 'running');
  await clickMenuItem(app, 'stop');
  await expect(runStatus(window)).toHaveAttribute('data-status', 'stopped');
  expect(errors).toEqual([]);
});

test('should not restart the code when Stop is pressed right after typing', async () => {
  launched = await launchApp();
  const { window, errors } = launched;
  await typeIntoEditor(window, 'for(;;){}');
  await expect(runStatus(window)).toHaveAttribute('data-status', 'running');
  await expect(runStatus(window)).toHaveAccessibleName('Stop');
  // Type and stop at once, inside the autorun debounce window.
  await window.keyboard.type(' ');
  await window.getByTestId('run-button').click();
  await expect(runStatus(window)).toHaveAttribute('data-status', 'stopped');
  await window.waitForTimeout(500);
  await expect(runStatus(window)).toHaveAttribute('data-status', 'stopped');
  expect(errors).toEqual([]);
});

test('should show the first entries of a flood with a dropped count and keep repainting', async ({}, testInfo) => {
  launched = await launchApp();
  const { window, errors } = launched;
  await startFrameGapProbe(window);
  await typeIntoEditor(window, 'for (let i = 0; i < 1e6; i++) console.log(i)');

  await expect(outputLine(window, 1).getByTestId('dropped-count')).toHaveText(/999000 not recorded/, { timeout: 15_000 });
  await expect(outputLine(window, 1).getByTestId('dropped-count')).toBeInViewport();
  await expect(outputLine(window, 1)).toContainText('0  1  2');
  await expect(runStatus(window)).toHaveAttribute('data-status', 'completed');
  const maxFrameGapMs = await window.evaluate(() => (globalThis as unknown as FrameProbeWindow).__maxFrameGapMs ?? 0);
  testInfo.annotations.push({ type: 'max frame gap (ms)', description: maxFrameGapMs.toFixed(1) });
  console.info(`[flood] max frame gap ${maxFrameGapMs.toFixed(1)} ms`);
  // Locally a gap should stay under 100 ms; this loose bound only catches a frozen window in CI.
  expect(maxFrameGapMs).toBeLessThan(1000);
  await testInfo.attach('flood', { body: await window.screenshot(), contentType: 'image/png' });
  expect(errors).toEqual([]);
});
