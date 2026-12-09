import { expect, test } from '@playwright/test';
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

/** Longest rest on a word that still counts as passing over it, not as asking for a hover. */
const READING_REST_LIMIT_MS = 250;

const CODE = [
  "const user = { name: 'Ann', age: 30 }",
  'const doubled = [1, 2, 3].map((x) => x * 2)',
  "console.log('hello', user.name, doubled)",
  'function sum(a: number, b: number) { return a + b }',
  'sum(2, 3)',
  'user.age + 1',
].join('\n');

function seedProfile(): string {
  profile = mkdtempSync(path.join(os.tmpdir(), 'iskorka-e2e-smooth-'));
  writeFileSync(path.join(profile, 'drafts.json'), JSON.stringify({ open: [{ id: 'sample', code: CODE }], activeId: 'sample', closed: [] }));
  return profile;
}

// Type hovers opened under the pointer as it moved over the code, so it kept
// landing on them. A pointer passing over a word stays on it for a moment;
// that must not open hovers. The text cursor is kept on, even on macOS 26,
// where the app shows only the arrow (Electron bug #54817, pointer.spec.ts), so
// a hover taking it over still shows here.
test('should keep the text cursor and open no hover while the pointer passes over code', async () => {
  launched = await launchApp({ userDataDirectory: seedProfile(), extraEnv: { ISKORKA_ARROW_CURSOR: '0' } });
  const { window, errors } = launched;
  await expect(window.locator('[data-testid="output-line"][data-line="5"]')).toHaveText('5');
  const box = await window.getByTestId('code-editor').locator('.view-lines').boundingBox();
  if (!box) throw new Error('the editor has no box');
  const lineHeight = await window.getByTestId('code-editor').locator('.view-line').first().evaluate((line) => line.getBoundingClientRect().height);
  const charWidth = 8.4;
  const lines = [3, 2, 1, 0, 1, 2, 3, 4, 5, 4, 3, 2];
  const columns = [4, 10, 16, 8, 20, 6, 14, 22, 3, 12];

  const cursors = new Map<string, number>();
  let hovers = 0;
  let wordsWithinPace = 0;
  for (let step = 0; step < 24; step++) {
    const x = box.x + 12 + (columns[step % columns.length] ?? 0) * charWidth;
    const y = box.y + lineHeight / 2 + (lines[step % lines.length] ?? 0) * lineHeight;
    // About 200 ms on a word, with the small tremor of a hand on a mouse. A
    // hover is counted only while the rest is still under 250 ms, so a slow
    // machine that stretches the rest past the hover delay does not fail the test.
    const arrived = Date.now();
    let elapsed = 0;
    for (let tremor = 0; tremor < 3; tremor++) {
      await window.mouse.move(x, y + (tremor % 2));
      await window.waitForTimeout(70);
      const under = await window.evaluate(([px, py]) => {
        const element = document.elementFromPoint(px, py);
        return { cursor: element ? getComputedStyle(element).cursor : 'none', hover: document.querySelector('.monaco-hover:not(.hidden)') !== null };
      }, [x, y] as const);
      elapsed = Date.now() - arrived;
      if (elapsed >= READING_REST_LIMIT_MS) break;
      cursors.set(under.cursor, (cursors.get(under.cursor) ?? 0) + 1);
      if (under.hover) hovers += 1;
    }
    if (elapsed < READING_REST_LIMIT_MS + 100) wordsWithinPace += 1;
    // Off the word before the next rest, as the pointer travels.
    await window.mouse.move(box.x + box.width - 4, y);
    await window.waitForTimeout(150);
  }
  // Most rests must have kept the reading pace, or the test proves nothing.
  expect(wordsWithinPace).toBeGreaterThanOrEqual(18);
  expect([...cursors.keys()]).toEqual(['text']);
  expect(hovers).toBe(0);
  expect(errors).toEqual([]);
});

test('should open the hover when the pointer rests on a word', async () => {
  launched = await launchApp({ userDataDirectory: seedProfile() });
  const { window } = launched;
  await expect(window.locator('[data-testid="output-line"][data-line="5"]')).toHaveText('5');
  // The invisible test window lets the real pointer through, and the real
  // pointer passing over it moves the page's pointer off the word; rest again then.
  await expect(async () => {
    await window.mouse.move(0, 0);
    await window.getByTestId('code-editor').locator('.view-line').nth(4).getByText('sum').hover();
    await expect(window.locator('.monaco-hover').filter({ hasText: 'function sum' }).first()).toBeVisible({ timeout: 2000 });
  }).toPass({ timeout: 15_000 });
});
