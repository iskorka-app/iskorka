import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo, Server } from 'node:net';
import os from 'node:os';
import path from 'node:path';

import { launchApp } from './app.ts';
import type { LaunchedApp } from './app.ts';
import { installReact } from './react-store.ts';

// The Browser + Node environment: a page with the DOM and Node at once.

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

/** A profile with one Browser + Node draft and a file in the draft's own working folder. */
function seedProfile(code: string): string {
  profile = mkdtempSync(path.join(os.tmpdir(), 'iskorka-e2e-browser-node-'));
  writeFileSync(path.join(profile, 'drafts.json'), JSON.stringify({ open: [{ id: 'draft', code, environment: 'browser-node' }], activeId: 'draft', closed: [] }));
  mkdirSync(path.join(profile, 'drafts', 'draft'), { recursive: true });
  writeFileSync(path.join(profile, 'drafts', 'draft', 'note.txt'), 'from the working folder');
  return profile;
}

const outputLine = (window: Page, line: number) => window.locator(`[data-testid="output-line"][data-line="${line}"]`);
const runStatus = (window: Page) => window.getByTestId('run-button');

test('should fetch from a server and read a file of the working folder in one draft', async () => {
  server = createServer((_request, response) => {
    response.writeHead(200, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
    response.end(JSON.stringify({ answer: 42 }));
  });
  await new Promise<void>((resolve) => server?.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  const code = [
    "import fs from 'node:fs'",
    "fs.readFileSync('note.txt', 'utf8')",
    `const response = await fetch('http://127.0.0.1:${port}/answer')`,
    'await response.json()',
    "document.getElementById('root')!.tagName",
  ].join('\n');
  launched = await launchApp({ userDataDirectory: seedProfile(code) });
  const { window } = launched;
  await expect(outputLine(window, 2)).toHaveText('from the working folder');
  await expect(outputLine(window, 4)).toHaveText('{ answer: 42 }');
  await expect(outputLine(window, 5)).toHaveText('DIV');
  await expect(runStatus(window)).toHaveAttribute('data-status', 'completed');
  expect(launched.errors).toEqual([]);
});

test('should take a package from the store through require', async () => {
  const directory = seedProfile("import { version } from 'react'\ntypeof version");
  installReact(directory);
  launched = await launchApp({ userDataDirectory: directory });
  await expect(outputLine(launched.window, 2)).toHaveText('string');
});

test('should keep the page where it is when the code navigates or opens a window', async () => {
  const code = "const opened = window.open('https://example.com/')\nopened\nlocation.href = 'https://example.com/'\ntop!.location.href = 'https://example.com/'";
  launched = await launchApp({ userDataDirectory: seedProfile(code) });
  const { app, window } = launched;
  await expect(outputLine(window, 2)).toHaveText('null');
  await window.waitForTimeout(500);
  const page = app.windows().find((candidate) => candidate.url().startsWith('runner://'));
  if (!page) throw new Error('no page of the draft');
  // Neither the page nor the frame of the run left: no window, no frame on another site.
  expect(page.url()).toBe('runner://tab/index.html');
  expect(page.frames().map((frame) => frame.url())).toEqual(['runner://tab/index.html', 'runner://tab/run.html']);
  expect(app.windows().some((candidate) => candidate.url().includes('example.com'))).toBe(false);
});

test('should stop an endless loop in a Browser + Node draft', async () => {
  const profileDirectory = seedProfile('for (;;) {}');
  // Only Stop ends the loop: with the loop guard's second, a slow Windows runner saw it fail before running.
  writeFileSync(path.join(profileDirectory, 'settings.json'), JSON.stringify({ version: 2, loopGuardMode: 'off' }));
  launched = await launchApp({ userDataDirectory: profileDirectory });
  const { window } = launched;
  await expect(runStatus(window)).toHaveAttribute('data-status', 'running');
  await expect(runStatus(window)).toHaveAccessibleName('Stop');
  await window.getByTestId('run-button').click();
  await expect(runStatus(window)).toHaveAttribute('data-status', 'stopped');
  await window.getByTestId('code-editor').locator('.view-lines').click();
  await window.keyboard.press('ControlOrMeta+A');
  await window.keyboard.type("typeof require + ' ' + typeof document");
  await expect(outputLine(window, 1)).toHaveText('function object');
});
