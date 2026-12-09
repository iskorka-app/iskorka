import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';

import { launchApp } from './app.ts';
import type { LaunchedApp } from './app.ts';

let launched: LaunchedApp | undefined;

test.afterEach(async () => {
  await launched?.close();
  launched = undefined;
});

async function typeCode(window: Page, code: string): Promise<void> {
  await window.getByTestId('code-editor').locator('.view-lines').click();
  await window.keyboard.type(code);
}

const outputLine = (window: Page, line: number) => window.locator(`[data-testid="output-line"][data-line="${line}"]`);
const inspector = (window: Page) => window.getByTestId('value-inspector');
/** A tree node by its `name: ` prefix; the first match is the shallowest. */
const treeNode = (window: Page, name: string) => inspector(window).locator(`[data-testid="value-node"][data-name="${name}: "]`).first();

test('should open an object of 10 000 keys and load its keys a hundred at a time', async ({}, testInfo) => {
  launched = await launchApp();
  const { window, errors } = launched;
  await typeCode(window, "Object.fromEntries(Array.from({ length: 10000 }, (_, i) => ['k' + i, i]))");
  await expect(outputLine(window, 1)).toContainText('…9900 more');

  await outputLine(window, 1).getByTestId('entry').click();
  const nodes = inspector(window).getByTestId('value-node');
  // The root and the hundred keys of the preview, shown at once.
  await expect(nodes).toHaveCount(101);
  await expect(inspector(window).getByTestId('value-more')).toHaveText('Show 100 more of 9900');
  await inspector(window).getByTestId('value-more').click();
  await expect(nodes).toHaveCount(201);
  await expect(treeNode(window, 'k199')).toContainText('199');
  await testInfo.attach('value tree', { body: await window.screenshot(), contentType: 'image/png' });
  expect(errors).toEqual([]);
});

test('should open nested values past the preview depth', async () => {
  launched = await launchApp();
  const { window } = launched;
  await typeCode(window, '({ a: { b: { c: { d: 1 } } } })');
  await expect(outputLine(window, 1)).toHaveText('{ a: { b: {…} } }');
  await outputLine(window, 1).getByTestId('entry').click();

  await treeNode(window, 'a').getByTestId('value-node-toggle').first().click();
  await treeNode(window, 'b').getByTestId('value-node-toggle').first().click();
  // c is past the preview: its children come from the engine by handle.
  await treeNode(window, 'c').getByTestId('value-node-toggle').first().click();
  await expect(treeNode(window, 'd')).toContainText('d: 1');
});

test('should call a getter on click and show what it threw', async () => {
  launched = await launchApp();
  const { window } = launched;
  await typeCode(window, "({ get answer() { return 40 + 2 }, get broken() { throw new Error('nope') } })");
  await expect(outputLine(window, 1)).toHaveText('{ answer: (…), broken: (…) }');
  await outputLine(window, 1).getByTestId('entry').click();

  await treeNode(window, 'answer').getByTestId('value-getter').click();
  await expect(treeNode(window, 'answer')).toContainText('answer: 42');
  await treeNode(window, 'broken').getByTestId('value-getter').click();
  await expect(treeNode(window, 'broken').getByTestId('value-getter-threw')).toHaveText('threw Error: nope');
});

test('should say so when a value belongs to a run that is gone', async () => {
  launched = await launchApp();
  const { window } = launched;
  await typeCode(window, '({ deep: { x: { y: 1 } } })');
  await expect(outputLine(window, 1)).toHaveText('{ deep: { x: {…} } }');
  await outputLine(window, 1).getByTestId('entry').click();
  await treeNode(window, 'deep').getByTestId('value-node-toggle').first().click();

  // A syntax error keeps the old entries, dimmed, but their run is replaced.
  await window.getByTestId('code-editor').locator('.view-lines').click();
  await window.keyboard.press('End');
  await window.keyboard.type(' +');
  await expect(window.getByTestId('output-pane').locator('.output')).toHaveAttribute('data-stale', 'true');
  await treeNode(window, 'x').getByTestId('value-node-toggle').first().click();
  await expect(treeNode(window, 'x').getByTestId('value-node-message')).toHaveText('The values of this run are gone: a newer run replaced it.');
});
