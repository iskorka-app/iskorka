#!/usr/bin/env node
/**
 * Script: render the link preview card (og:image) of the site.
 *
 * Created: 2026-11-30
 * Status: active
 *
 * Purpose:
 *   Render apps/site/og/card.html at 1200 x 630 in headless Chromium and save it as apps/site/public/og.png, the
 *   picture that messengers and social sites show with a link to the site.
 *
 * Context:
 *   The card is plain HTML with the site's own font and a real recording's last frame (images/slide-ts.webp), so
 *   it follows the brand without a design tool. Like check.mjs it borrows Playwright from the desktop app.
 *
 * When to use:
 *   After a change to og/card.html, or to the headline, the mark or slide-ts.webp it shows.
 * When not to use:
 *   It does not check the result; look at public/og.png, and run check.mjs, which checks its size.
 *
 * Inputs:
 *   - apps/site/og/card.html and what it loads from apps/site/public (font, slide-ts.webp)
 *   - <repo>/apps/desktop, only to load @playwright/test from its node_modules
 *   - SHELL_EXE: path to chrome-headless-shell (Playwright's), optional; Playwright's default Chromium otherwise
 * Outputs:
 *   - apps/site/public/og.png (overwritten)
 * Side effects:
 *   - Listens on 127.0.0.1 on a port the OS picks, only while it runs; no window is shown
 * Safety / idempotency:
 *   Writes only public/og.png; safe to rerun, the same card gives the same picture.
 *
 * Usage:
 *   SHELL_EXE=<Playwright's chromium_headless_shell folder>/chrome-headless-shell-mac-arm64/chrome-headless-shell \
 *     node apps/site/scripts/og-image.mjs apps/desktop
 *
 * Related:
 *   - apps/site/README.md, apps/site/scripts/check.mjs
 */

import { createReadStream, existsSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const CARD = { width: 1200, height: 630 };
const TYPES = { '.html': 'text/html; charset=utf-8', '.woff2': 'font/woff2', '.webp': 'image/webp' };

const [appDir] = process.argv.slice(2);
if (!appDir) {
  console.error('usage: node apps/site/scripts/og-image.mjs <repo>/apps/desktop');
  process.exit(2);
}
const siteDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const output = path.join(siteDir, 'public', 'og.png');
const require = createRequire(path.resolve(appDir, 'package.json'));
const { chromium } = require('@playwright/test');

function log(event, data = {}) {
  console.log(JSON.stringify({ ts: new Date().toISOString(), event, ...data }));
}

// Served over HTTP rather than opened as a file: Chromium refuses fonts loaded from file:// pages.
const server = createServer((request, response) => {
  let file;
  try {
    file = path.join(siteDir, decodeURIComponent(new URL(request.url ?? '/', 'http://localhost').pathname));
  } catch {
    response.writeHead(400).end();
    return;
  }
  // Inside apps/site only: a sibling folder whose name starts with "site" is outside too.
  const relative = path.relative(siteDir, file);
  if (relative.startsWith('..') || path.isAbsolute(relative) || !existsSync(file) || !statSync(file).isFile()) {
    response.writeHead(404).end();
    return;
  }
  response.writeHead(200, { 'content-type': TYPES[path.extname(file)] ?? 'application/octet-stream' });
  createReadStream(file).pipe(response);
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const origin = `http://127.0.0.1:${server.address().port}`;
log('render_started', { card: path.join(siteDir, 'og', 'card.html'), output });

const browser = await chromium.launch(process.env.SHELL_EXE ? { executablePath: process.env.SHELL_EXE } : {});
try {
  const page = await browser.newPage({ viewport: CARD, deviceScaleFactor: 1 });
  const failed = [];
  page.on('response', (response) => response.status() >= 400 && failed.push(`HTTP ${response.status()}: ${response.url()}`));
  await page.goto(`${origin}/og/card.html`, { waitUntil: 'load' });
  await page.evaluate(() => document.fonts.ready);
  const fontLoaded = await page.evaluate(() => document.fonts.check("700 90px 'Space Grotesk'"));
  if (failed.length || !fontLoaded) throw new Error(`card did not load whole: ${[...failed, fontLoaded ? '' : 'font missing'].join(' ')}`);
  await page.screenshot({ path: output, clip: { x: 0, y: 0, ...CARD } });
  log('render_finished', { output, bytes: statSync(output).size });
} finally {
  await browser.close();
  server.close();
}
