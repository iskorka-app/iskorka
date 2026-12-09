import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';

import { launchApp, openSettings } from './app.ts';
import type { LaunchedApp } from './app.ts';

// On macOS 26 every cursor but the arrow flickers (Electron bug #54817),
// so there the app shows only the arrow.
// ISKORKA_ARROW_CURSOR forces the choice either way on any system.
// The system cursor itself is checked by pointer-flicker.spec.ts.

let launched: LaunchedApp | undefined;

test.afterEach(async () => {
  await launched?.close();
  launched = undefined;
});

/** Every element of the page, shadow roots included, whose cursor is not the arrow. */
function nonArrowCursors(window: Page): Promise<string[]> {
  return window.evaluate(() => {
    const found: string[] = [];
    const visit = (root: Document | ShadowRoot): void => {
      for (const element of root.querySelectorAll('*')) {
        const { cursor } = getComputedStyle(element);
        if (cursor !== 'default') found.push(`${element.tagName.toLowerCase()}.${[...element.classList].join('.')}: ${cursor}`);
        if (element.shadowRoot) visit(element.shadowRoot);
      }
    };
    visit(document);
    return found;
  });
}

function cursorOf(window: Page, selector: string): Promise<string> {
  return window.locator(selector).first().evaluate((element) => getComputedStyle(element).cursor);
}

test('should show only the arrow over code, buttons, the splitter and dialogs when the arrow-only cursor is on', async () => {
  launched = await launchApp({ extraEnv: { ISKORKA_ARROW_CURSOR: '1' } });
  const { app, window, errors } = launched;
  await window.getByTestId('code-editor').locator('.view-lines').click();
  await window.keyboard.type('[1, 2, 3].map((n) => n * 2)');
  await expect(window.locator('[data-testid="output-line"][data-line="1"]')).toBeVisible();
  expect(await nonArrowCursors(window)).toEqual([]);

  await openSettings(app, window, 'appearance');
  expect(await nonArrowCursors(window)).toEqual([]);
  expect(errors).toEqual([]);
});

test('should keep the text, hand and resize cursors when the arrow-only cursor is off', async () => {
  launched = await launchApp({ extraEnv: { ISKORKA_ARROW_CURSOR: '0' } });
  const { window } = launched;
  await expect(window.getByTestId('code-editor').locator('.view-lines')).toBeVisible();
  expect(await cursorOf(window, '[data-testid="code-editor"] .view-lines')).toBe('text');
  expect(await cursorOf(window, '[data-testid="activity-drafts"]')).toBe('pointer');
  expect(await cursorOf(window, '.pane-splitter')).toBe('col-resize');
});
