import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';

import { launchApp } from './app.ts';
import type { LaunchedApp } from './app.ts';

let launched: LaunchedApp | undefined;

test.afterEach(async () => {
  await launched?.close();
  launched = undefined;
});

async function typeLines(window: Page, lines: string[]): Promise<void> {
  await window.getByTestId('code-editor').locator('.view-lines').click();
  for (const [index, line] of lines.entries()) {
    if (index > 0) await window.keyboard.press('Enter');
    await window.keyboard.type(line);
  }
}

const outputLine = (window: Page, line: number) => window.locator(`[data-testid="output-line"][data-line="${line}"]`);

test('should show class instances, maps and strings the way a developer expects', async ({}, testInfo) => {
  launched = await launchApp();
  const { window, errors } = launched;
  await typeLines(window, [
    'class Point { constructor(public x: number, public y: number) {} }',
    'new Point(1, 2)',
    "new Map([['a', 1]])",
    "'plain text'",
    // A line starting with [ would continue the string above (ASI): 'plain text'['quoted'].
    "const quoted = ['quoted']",
    'quoted',
  ]);

  await expect(outputLine(window, 2)).toHaveText('Point { x: 1, y: 2 }');
  await expect(outputLine(window, 3)).toHaveText("Map(1) {'a' => 1}");
  await expect(outputLine(window, 4)).toHaveText('plain text');
  await expect(outputLine(window, 6)).toHaveText("['quoted']");
  await testInfo.attach('values', { body: await window.screenshot(), contentType: 'image/png' });
  expect(errors).toEqual([]);
});
