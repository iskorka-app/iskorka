#!/usr/bin/env node
/**
 * Script: render the site's link preview card (og:image) and the README banner.
 *
 * Created: 2026-11-30
 * Last updated: 2026-12-14 (also renders the README banner, light and dark; was og-image.mjs)
 * Status: active
 *
 * Purpose:
 *   Render the HTML cards in apps/site/cards in headless Chromium and save them as PNG:
 *   - cards/card.html at 1200 x 630 as apps/site/public/og.png, the picture that messengers and social sites show
 *     with a link to the site, and that the repository uses as its social preview;
 *   - cards/banner.html at 1600 x 900, twice the pixels, as .github/banner-light.png and .github/banner-dark.png,
 *     the banner at the top of the README, one per GitHub colour scheme.
 *
 * Context:
 *   The cards are plain HTML with the site's own font and real pictures of the app (images/slide-ts.webp,
 *   images/hero.webp), so they follow the site without a design tool. Like check.mjs it borrows Playwright from the
 *   desktop app.
 *
 * When to use:
 *   After a change to a card, or to the headline, the mark or the pictures they show.
 * When not to use:
 *   It does not check the result; look at the pictures, and run check.mjs, which checks og.png's size.
 *
 * Inputs:
 *   - apps/site/cards/*.html and what they load from apps/site/public (font, slide-ts.webp, hero.webp)
 *   - <repo>/apps/desktop, only to load @playwright/test from its node_modules
 *   - SHELL_EXE: path to chrome-headless-shell (Playwright's), optional; Playwright's default Chromium otherwise
 *   - pngquant on PATH, optional: it shrinks the banners about threefold; without it they are saved as rendered
 * Outputs (overwritten):
 *   - apps/site/public/og.png
 *   - .github/banner-light.png, .github/banner-dark.png
 * Side effects:
 *   - Listens on 127.0.0.1 on a port the OS picks, only while it runs; no window is shown
 * Safety / idempotency:
 *   Writes only the pictures above; safe to rerun, the same cards give the same pictures.
 *
 * Usage:
 *   SHELL_EXE=<Playwright's chromium_headless_shell folder>/chrome-headless-shell-mac-arm64/chrome-headless-shell \
 *     node apps/site/scripts/render-cards.mjs apps/desktop
 *
 * Related:
 *   - apps/site/README.md, apps/site/scripts/check.mjs, README.md (shows the banners)
 */

import { execFileSync } from 'node:child_process';
import { createReadStream, existsSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const TYPES = { '.html': 'text/html; charset=utf-8', '.woff2': 'font/woff2', '.webp': 'image/webp' };

const [appDir] = process.argv.slice(2);
if (!appDir) {
  console.error('usage: node apps/site/scripts/render-cards.mjs <repo>/apps/desktop');
  process.exit(2);
}
const siteDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const githubDir = path.resolve(siteDir, '..', '..', '.github');
// The banners are drawn at twice their size, so the README's code stays sharp on dense screens, and shrunk with
// pngquant; og.png stays at its declared size, which check.mjs holds it to.
const CARDS = [
  { page: 'cards/card.html', width: 1200, height: 630, scale: 1, output: path.join(siteDir, 'public', 'og.png') },
  { page: 'cards/banner.html#light', width: 1600, height: 900, scale: 2, transparent: true, quantize: true, output: path.join(githubDir, 'banner-light.png') },
  { page: 'cards/banner.html#dark', width: 1600, height: 900, scale: 2, transparent: true, quantize: true, output: path.join(githubDir, 'banner-dark.png') },
];
const require = createRequire(path.resolve(appDir, 'package.json'));
const { chromium } = require('@playwright/test');

function log(event, data = {}) {
  console.log(JSON.stringify({ ts: new Date().toISOString(), event, ...data }));
}

function quantize(file) {
  try {
    execFileSync('pngquant', ['--force', '--skip-if-larger', '--quality', '80-100', '--speed', '1', '--output', file, file]);
    return true;
  } catch (error) {
    // 98 and 99: pngquant kept the file, the smaller one would not have reached the quality asked for
    if (error.status === 98 || error.status === 99) return false;
    if (error.code === 'ENOENT') {
      log('quantize_skipped', { output: file, reason: 'pngquant not on PATH' });
      return false;
    }
    throw error;
  }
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
log('render_started', { cards: CARDS.map((card) => card.page) });

const browser = await chromium.launch(process.env.SHELL_EXE ? { executablePath: process.env.SHELL_EXE } : {});
try {
  for (const card of CARDS) {
    const viewport = { width: card.width, height: card.height };
    const page = await browser.newPage({ viewport, deviceScaleFactor: card.scale });
    const failed = [];
    page.on('response', (response) => response.status() >= 400 && failed.push(`HTTP ${response.status()}: ${response.url()}`));
    await page.goto(`${origin}/${card.page}`, { waitUntil: 'load' });
    await page.evaluate(() => document.fonts.ready);
    const fontLoaded = await page.evaluate(() => document.fonts.check("700 90px 'Space Grotesk'"));
    if (failed.length || !fontLoaded) throw new Error(`${card.page} did not load whole: ${[...failed, fontLoaded ? '' : 'font missing'].join(' ')}`);
    await page.screenshot({ path: card.output, clip: { x: 0, y: 0, ...viewport }, omitBackground: Boolean(card.transparent) });
    await page.close();
    const renderedBytes = statSync(card.output).size;
    const quantized = card.quantize ? quantize(card.output) : false;
    log('card_rendered', { card: card.page, output: card.output, rendered_bytes: renderedBytes, bytes: statSync(card.output).size, quantized });
  }
  log('render_finished', { outputs: CARDS.map((card) => card.output) });
} finally {
  await browser.close();
  server.close();
}
