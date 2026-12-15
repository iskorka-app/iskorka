import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo, Server } from 'node:net';
import os from 'node:os';
import path from 'node:path';

import { chooseEnvironment, launchApp } from './app.ts';
import type { LaunchedApp } from './app.ts';
import { installReact } from './react-store.ts';

// The Browser environment: the draft runs in a page of its own, with the
// same output as in Node.

let launched: LaunchedApp | undefined;
let profile: string | undefined;
let server: Server | undefined;

test.afterEach(async () => {
  await launched?.close();
  launched = undefined;
  if (profile) rmSync(profile, { recursive: true, force: true });
  profile = undefined;
  await new Promise((resolve) => (server ? server.close(resolve) : resolve(undefined)));
  server = undefined;
});

function seedProfile(code: string, extra: { logpoints?: number[]; environment?: string } = { environment: 'browser' }): string {
  profile = mkdtempSync(path.join(os.tmpdir(), 'iskorka-e2e-browser-'));
  const draft = { id: 'draft', code, environment: 'browser', ...extra };
  writeFileSync(path.join(profile, 'drafts.json'), JSON.stringify({ open: [draft], activeId: 'draft', closed: [] }));
  return profile;
}

const outputLine = (window: Page, line: number) => window.locator(`[data-testid="output-line"][data-line="${line}"]`);
const lineError = (window: Page, line: number) => outputLine(window, line).getByTestId('line-error');
const runStatus = (window: Page) => window.getByTestId('run-button');

async function replaceCode(window: Page, code: string): Promise<void> {
  await window.getByTestId('code-editor').locator('.view-lines').click();
  await window.keyboard.press('ControlOrMeta+A');
  await window.keyboard.type(code);
}

test('should run a Browser draft in a page with the DOM and without Node', async () => {
  const code = [
    'const root = document.getElementById("root")',
    'root.textContent = "hi"',
    'root.outerHTML //?',
    ';[typeof window, typeof require, typeof process]',
    "console.warn('careful', 1 + 1)",
    'const doubled = [1, 2].map((x) => x * 2)',
  ].join('\n');
  launched = await launchApp({ userDataDirectory: seedProfile(code, { logpoints: [6] }) });
  const { window } = launched;
  await expect(outputLine(window, 3)).toHaveText('<div id="root">hi</div>');
  await expect(outputLine(window, 4)).toHaveText(`['object', 'undefined', 'undefined']`);
  await expect(outputLine(window, 5)).toContainText('careful 2');
  await expect(outputLine(window, 6)).toHaveText('[2, 4]');
  await expect(runStatus(window)).toHaveAttribute('data-status', 'completed');
  expect(launched.errors).toEqual([]);
});

test('should put a runtime error of a Browser draft on its line', async () => {
  launched = await launchApp({ userDataDirectory: seedProfile("const list = [1]\n\nlist.missing.length\n'not reached'") });
  const { window } = launched;
  await expect(lineError(window, 3)).toContainText("TypeError: Cannot read properties of undefined (reading 'length')");
  await expect(runStatus(window)).toHaveAttribute('data-status', 'failed');
});

test('should fetch from a server in a Browser draft', async () => {
  server = createServer((_request, response) => {
    response.writeHead(200, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
    response.end(JSON.stringify({ answer: 42 }));
  });
  await new Promise<void>((resolve) => server?.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  launched = await launchApp({ userDataDirectory: seedProfile(`const response = await fetch('http://127.0.0.1:${port}/answer')\nawait response.json()`) });
  await expect(outputLine(launched.window, 2)).toHaveText('{ answer: 42 }');
});

test('should stop an endless loop in a Browser draft and run the next code', async () => {
  const profileDirectory = seedProfile('globalThis.leftover = 1\nfor (;;) {}', { environment: 'browser' });
  // Only Stop ends the loop: with the loop guard's second, a slow runner's click came after it (failed, not stopped).
  writeFileSync(path.join(profileDirectory, 'settings.json'), JSON.stringify({ version: 2, loopGuardMode: 'off' }));
  launched = await launchApp({ userDataDirectory: profileDirectory });
  const { window } = launched;
  await expect(runStatus(window)).toHaveAttribute('data-status', 'running');
  await expect(runStatus(window)).toHaveAccessibleName('Stop');
  await window.getByTestId('run-button').click();
  await expect(runStatus(window)).toHaveAttribute('data-status', 'stopped');
  await replaceCode(window, 'typeof globalThis.leftover');
  await expect(outputLine(window, 1)).toHaveText('undefined');
  expect(launched.errors).toEqual([]);
});

test('should stop a loop with the loop guard on its line in a Browser draft', async () => {
  launched = await launchApp({ userDataDirectory: seedProfile('let n = 0\nwhile (true) n++') });
  await expect(lineError(launched.window, 2)).toContainText('LoopGuardError', { timeout: 10_000 });
});

test('should keep a completed Browser run completed while its page logs later', async () => {
  launched = await launchApp({ userDataDirectory: seedProfile("const timer = setTimeout(() => console.log('later'), 400)\n'now'") });
  const { window } = launched;
  await expect(outputLine(window, 2)).toHaveText('now');
  await expect(runStatus(window)).toHaveAttribute('data-status', 'completed');
  await expect(outputLine(window, 1)).toHaveText('later');
  await expect(runStatus(window)).toHaveAttribute('data-status', 'completed');
});

test('should run a draft again in its new environment', async () => {
  launched = await launchApp({ userDataDirectory: seedProfile('typeof window', { environment: 'node' }) });
  const { window } = launched;
  await expect(outputLine(window, 1)).toHaveText('undefined');
  await chooseEnvironment(window, 'Browser');
  await expect(outputLine(window, 1)).toHaveText('object');
  await chooseEnvironment(window, 'Node');
  await expect(outputLine(window, 1)).toHaveText('undefined');
  expect(launched.errors).toEqual([]);
});

test('should close the page of a Browser draft with its tab', async () => {
  launched = await launchApp({ userDataDirectory: seedProfile('1 + 1') });
  const { app, window } = launched;
  await expect(outputLine(window, 1)).toHaveText('2');
  // Pages of Browser drafts live in sessions of their own; the window has the default one.
  const pages = () => app.evaluate(({ session, webContents }) => webContents.getAllWebContents().filter((contents) => contents.session !== session.defaultSession).length);
  expect(await pages()).toBe(1);
  await window.getByTestId('close-draft').click();
  await expect.poll(pages).toBe(0);
  expect(launched.errors).toEqual([]);
});

test('should render React from the package store with one React for its hooks', async ({}, testInfo) => {
  const code = [
    "import { useEffect, useState } from 'react'",
    "import { createRoot } from 'react-dom/client'",
    'function Counter() {',
    '  const [count, setCount] = useState(0)',
    "  useEffect(() => console.log('rendered', count), [count])",
    '  return <button id="counter" onClick={() => setCount(count + 1)}>{count}</button>',
    '}',
    "createRoot(document.getElementById('root')!).render(<Counter />)",
    "const timer = setTimeout(() => document.getElementById('counter')?.click(), 300)",
  ].join('\n');
  const directory = seedProfile(code);
  installReact(directory);
  launched = await launchApp({ userDataDirectory: directory });
  const { window } = launched;
  // Clicked once by the code: the second render logs 1 on the same line.
  await expect(outputLine(window, 5)).toContainText('rendered 1', { timeout: 15_000 });
  await expect(outputLine(window, 5)).toContainText('rendered 0');
  await testInfo.attach('react output', { body: await window.screenshot(), contentType: 'image/png' });
  await expect(window.locator('[data-testid="output-line"]')).toHaveCount(1);
  // React's development build stays quiet: no console notes of its own in the output.
  await expect(window.getByTestId('unattributed-entry')).toHaveCount(0);
  expect(launched.errors).toEqual([]);
});

test('should fail a Browser draft on the line of a package that is not installed', async () => {
  launched = await launchApp({ userDataDirectory: seedProfile("const sizes = [1, 2, 3]\nimport { chunk } from 'lodash-es'\nchunk(sizes, 2)") });
  await expect(lineError(launched.window, 2)).toContainText("Cannot find package 'lodash-es'. Install it in the Packages panel.");
});

test('should show DOM nodes as markup and open their children in the inspector', async () => {
  const code = [
    "const root = document.getElementById('root')!",
    "root.innerHTML = '<h1 class=\"title\">Hi</h1><ul>\\n  <li>one</li>\\n  <li>two</li>\\n</ul>'",
    "document.querySelector('h1')",
    "document.querySelector('ul')",
    "document.querySelectorAll('li')",
  ].join('\n');
  launched = await launchApp({ userDataDirectory: seedProfile(code) });
  const { window } = launched;
  await expect(outputLine(window, 3)).toHaveText('<h1 class="title">Hi</h1>');
  await expect(outputLine(window, 4)).toHaveText('<ul>…</ul>');
  await expect(outputLine(window, 5)).toHaveText('NodeList(2) [<li>one</li>, <li>two</li>]');

  await outputLine(window, 4).getByTestId('entry').click();
  const inspector = window.getByTestId('value-inspector');
  // Children of a DOM node come from the page when it opens; the indentation between them is left out.
  await expect(inspector.locator('.value-children .value-preview')).toHaveText(['<li>one</li>', '<li>two</li>']);
  expect(launched.errors).toEqual([]);
});

test('should say a Node module needs Browser + Node, on its import line', async () => {
  launched = await launchApp({ userDataDirectory: seedProfile("1 + 1\nimport fs from 'node:fs'\nfs.readFileSync") });
  await expect(lineError(launched.window, 2)).toContainText("'node:fs' is a Node module; the Browser environment has none. Switch the draft to Browser + Node to use it.");
});
