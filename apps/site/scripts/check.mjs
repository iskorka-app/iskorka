#!/usr/bin/env node
/**
 * Script: check the static site in headless Chromium.
 *
 * Created: 2026-11-25
 * Last updated: 2026-11-30 (the carousel's videos: load, size, bar as long as the video, plays, advances; nothing
 *   plays or loads under reduced motion; the server answers Range requests like a real host. Then the Features page
 *   too, and links between the pages; then the Features page's recordings; then the link preview tags and og.png;
 *   2026-12-16: pages by their addresses without .html, a canonical link, the old features.html address still opens;
 *   2026-12-25: the line with the latest release; 2026-12-31: the header's links on phones)
 * Status: active
 *
 * Purpose:
 *   Serve apps/site/public on a throwaway local port and look at each page (the landing and Features) at 1280, 768
 *   and 375 px: fonts loaded, no request leaves the machine, no horizontal scroll, no page errors, every image
 *   decoded, the install command right and not cut off, every link to the site's files loads, none to a .html
 *   address (/features, not features.html), and every #part exists, and the link preview: og:url and og:image on the
 *   install command's domain, og:url without .html and the same as the canonical link, og.png a PNG of the declared
 *   1200 x 630, the large card. The line with the latest release is either empty and hidden, as in the repository, or
 *   filled by stamp-release.mjs, with its link leading to the version it names, and the same on both pages. Then, on the landing, clicks Copy and checks the whole command was copied (into a stub: no clipboard is touched)
 *   and that install.sh is served. Then the carousel: each video loads at 1200 x 934 with its poster, each of its
 *   sources (MP4 and WebM) on its own too, its language's bar lasts as long as it does, the active one plays, a
 *   click starts another while the bar holds under the pointer, and the end of the bar moves to the next slide.
 *   Then the Features page's recordings: each keeps its row's height before it loads, its poster and each source
 *   match its declared size, it is a muted loop, and one plays once scrolled to and pauses once scrolled away.
 *   With reduced motion nothing loads or plays, on either page.
 *   In the header, at phone and tablet widths, on both pages: every link is on screen, on one line and inside the
 *   margins, and there is exactly one to the repository: GitHub's mark on phones, the word on wider screens.
 *   Saves full-page screenshots for a human look.
 *
 * Context:
 *   The site is plain files with no dependencies of its own, so it borrows Playwright from the desktop app.
 *
 * When to use:
 *   After any change to apps/site/public, before committing.
 * When not to use:
 *   It does not judge design or copy; read the screenshots.
 *
 * Inputs:
 *   - apps/site/public (served as is)
 *   - <repo>/apps/desktop, only to load @playwright/test from its node_modules
 *   - SHELL_EXE: path to chrome-headless-shell (Playwright's), optional; Playwright's default Chromium otherwise
 * Outputs:
 *   - <outdir>/site-<page>-<width>.png for index and features, at 1280, 768 and 375
 *   - a report on stdout; exit code 1 if any problem was found
 * Side effects:
 *   - Listens on 127.0.0.1 on a port the OS picks, only while it runs; closes it at the end
 *   - Writes the screenshots into <outdir>; no window is shown
 * Safety / idempotency:
 *   Read-only for the site; safe to rerun.
 *
 * Usage:
 *   node apps/site/scripts/check.mjs apps/desktop /tmp/site-shots
 *   SHELL_EXE=<Playwright's chromium_headless_shell folder>/chrome-headless-shell-mac-arm64/chrome-headless-shell \
 *     node apps/site/scripts/check.mjs apps/desktop /tmp/site-shots
 *
 * Related:
 *   - apps/site/README.md
 */
import { createReadStream, existsSync, mkdirSync, readFileSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const WIDTHS = [1280, 768, 375];
const PAGES = [{ name: 'index', path: '' }, { name: 'features', path: 'features' }];
// The header's own widths: small phones, a common one, and both sides of the styles' breakpoints.
const NAV_WIDTHS = [320, 360, 375, 430, 600, 640, 641, 820, 821];
const NAV_LINKS = ['How it works', 'Features', 'Languages', 'GitHub'];
const REPOSITORY = 'https://github.com/iskorka-app/iskorka';
// Up to this width the header shows GitHub's mark instead of the word.
const PHONE_MAX = 640;
// The mark's tap area reaches past the margin by the empty space around the mark.
const MARK_OVERHANG = 8.5;
const SETTLE_MS = 800;
const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
  '.sh': 'text/plain; charset=utf-8',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
};
const INSTALL_COMMAND = /^curl -fsSL https:\/\/[a-z0-9.-]+\/install\.sh \| sh$/;
const RELEASE_LINE = /^Version (\d+\.\d+\.\d+), [A-Z][a-z]+ \d{1,2}, \d{4}\. What’s new$/;
const SLIDE = { width: 1200, height: 934 };
// The size of og.png, the size link previews ask for.
const PREVIEW = { width: 1200, height: 630 };
const VIDEO_LOAD_MS = 10_000;
const PLAYING_MS = 5_000;
const STILL_TICK_S = 5;
const DURATION_SLACK_S = 0.05;
// MP4 and WebM of one recording may end a frame apart.
const SOURCE_SLACK_S = 0.1;

const [appDir, outDir] = process.argv.slice(2);
if (!appDir || !outDir) {
  console.error('usage: node apps/site/scripts/check.mjs <repo>/apps/desktop <outdir>');
  process.exit(2);
}
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'public');
const require = createRequire(path.resolve(appDir, 'package.json'));
const { chromium } = require('@playwright/test');
mkdirSync(outDir, { recursive: true });

function log(event, data = {}) {
  console.log(JSON.stringify({ ts: new Date().toISOString(), event, ...data }));
}

/**
 * The file a path names inside root, or undefined when it points outside (a sibling folder named public-x too). Like
 * GitHub Pages, a path with no extension names its .html file: /features is features.html.
 */
function fileInRoot(pathname) {
  let file = path.join(root, pathname.endsWith('/') ? `${pathname}index.html` : pathname);
  if (!path.extname(file) && !existsSync(file)) file += '.html';
  const relative = path.relative(root, file);
  return relative.startsWith('..') || path.isAbsolute(relative) ? undefined : file;
}

const server = createServer((request, response) => {
  let pathname;
  try {
    pathname = decodeURIComponent(new URL(request.url ?? '/', 'http://localhost').pathname);
  } catch {
    response.writeHead(400).end();
    return;
  }
  const file = fileInRoot(pathname);
  if (!file || !existsSync(file) || !statSync(file).isFile()) {
    response.writeHead(404).end();
    return;
  }
  const { size } = statSync(file);
  const headers = { 'content-type': TYPES[path.extname(file)] ?? 'application/octet-stream', 'accept-ranges': 'bytes' };
  // Media elements ask for byte ranges; any real host answers them, and Safari plays nothing from one that does not.
  const range = /^bytes=(\d*)-(\d*)$/.exec(request.headers.range ?? '');
  if (range) {
    // A suffix range longer than the file asks for all of it.
    const start = range[1] ? Number(range[1]) : Math.max(0, size - Number(range[2]));
    const end = range[1] && range[2] ? Math.min(Number(range[2]), size - 1) : size - 1;
    if (start >= size || start > end) {
      response.writeHead(416, { 'content-range': `bytes */${size}` }).end();
      return;
    }
    response.writeHead(206, { ...headers, 'content-range': `bytes ${start}-${end}/${size}`, 'content-length': end - start + 1 });
    createReadStream(file, { start, end }).pipe(response);
    return;
  }
  response.writeHead(200, { ...headers, 'content-length': size });
  createReadStream(file).pipe(response);
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const origin = `http://127.0.0.1:${server.address().port}`;
log('check_started', { root, origin, out: outDir });

const problems = [];
const watch = (page) => {
  page.on('pageerror', (error) => problems.push(`page error: ${error.message}`));
  page.on('console', (message) => message.type() === 'error' && problems.push(`console error: ${message.text()}`));
  page.on('request', (request) => !request.url().startsWith(origin) && !request.url().startsWith('data:') && problems.push(`external request: ${request.url()}`));
  page.on('response', (response) => response.status() >= 400 && problems.push(`HTTP ${response.status()}: ${response.url()}`));
};
/** The header's links a finger can reach right now: whole inside the header's margins, on one line, with nothing over them. */
function reachableNavLinks(page) {
  return page.evaluate((overhang) => [...document.querySelectorAll('.nav a:not(.brand)')].filter((link) => {
    const box = link.getBoundingClientRect();
    const nav = document.querySelector('.nav').getBoundingClientRect();
    if (!box.width || box.left < nav.left - 0.5 || box.top < 0 || box.right > nav.right + (link.matches('.repo-mark') ? overhang : 0.5) || box.bottom > innerHeight) return false;
    if (link.getClientRects().length > 1) return false;
    return link.contains(document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2));
  }).map((link) => ({ name: link.textContent.trim() || 'mark', href: link.href })), MARK_OVERHANG);
}
const isMedia = (url) => /\.(mp4|webm)$/.test(new URL(url).pathname);

/**
 * Links to files of the site that do not load, links to a part of a page that has no element with that id, and links
 * to a page by its .html address.
 */
function brokenLinks(page) {
  return page.evaluate(async () => {
    const broken = [];
    const pages = new Map([[location.pathname, document]]);
    for (const link of document.querySelectorAll('a[href]')) {
      const href = link.getAttribute('href');
      const url = new URL(href, location.href);
      if (url.origin !== location.origin) continue;
      // A page's address has no .html: /features, and / for the landing.
      if (url.pathname.endsWith('.html')) broken.push(`${href}: links to a .html address`);
      if (!pages.has(url.pathname)) {
        const response = await fetch(url.pathname);
        if (!response.ok) {
          broken.push(`${href}: HTTP ${response.status}`);
          continue;
        }
        pages.set(url.pathname, new DOMParser().parseFromString(await response.text(), 'text/html'));
      }
      const id = decodeURIComponent(url.hash.slice(1));
      if (id && !pages.get(url.pathname).getElementById(id)) broken.push(`${href}: no element #${id}`);
    }
    return broken;
  });
}
/**
 * What is wrong with the page's link preview: og:image and og:url must be absolute links to the site's own domain
 * (the one in the install command, since a preview is fetched from the live site), og:url the address without .html
 * and the same as the canonical link, the picture must exist in public/ as a PNG of the size the page declares, and
 * the card must be the large one.
 */
async function previewProblems(page, command) {
  const meta = await page.evaluate(() => Object.fromEntries(
    [...document.querySelectorAll('meta[property^="og:"], meta[name^="twitter:"]')].map((tag) => [tag.getAttribute('property') ?? tag.getAttribute('name'), tag.content]),
  ));
  const found = [];
  const host = new URL(command.split(' ').find((word) => word.startsWith('https://')) ?? 'https://invalid').host;
  for (const key of ['og:url', 'og:image']) {
    const value = meta[key] ?? '';
    if (!value.startsWith(`https://${host}/`)) found.push(`${key} is not a link to https://${host}/: ${JSON.stringify(value)}`);
  }
  if (meta['og:url']?.endsWith('.html')) found.push(`og:url ends in .html: ${meta['og:url']}`);
  const canonical = await page.evaluate(() => document.querySelector('link[rel="canonical"]')?.getAttribute('href'));
  if (canonical !== meta['og:url']) found.push(`canonical link is ${JSON.stringify(canonical)}, not og:url ${JSON.stringify(meta['og:url'])}`);
  if (meta['twitter:card'] !== 'summary_large_image') found.push(`twitter:card is ${JSON.stringify(meta['twitter:card'])}`);
  if (!meta['og:image:alt']) found.push('og:image:alt is missing');
  const file = path.join(root, new URL(meta['og:image'] ?? '', 'https://invalid').pathname);
  if (!file.startsWith(root) || !existsSync(file) || !statSync(file).isFile()) {
    found.push(`og:image ${meta['og:image']} is not in public/`);
    return found;
  }
  const bytes = readFileSync(file);
  if (bytes.subarray(1, 4).toString() !== 'PNG') {
    found.push(`og:image ${meta['og:image']} is not a PNG`);
    return found;
  }
  // A PNG's size sits in its first chunk (IHDR), right after the 8-byte signature and the chunk's length and type.
  const size = { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
  if (size.width !== PREVIEW.width || size.height !== PREVIEW.height) found.push(`og:image is ${size.width} x ${size.height}, not ${PREVIEW.width} x ${PREVIEW.height}`);
  if (Number(meta['og:image:width']) !== size.width || Number(meta['og:image:height']) !== size.height) {
    found.push(`og:image:width/height say ${meta['og:image:width']} x ${meta['og:image:height']}, the file is ${size.width} x ${size.height}`);
  }
  return found;
}

/** The latest release's line: empty and hidden, or shown with a link to the notes of the version it names. */
async function releaseLine(page) {
  const lines = await page.evaluate(() => [...document.querySelectorAll('[data-latest-release]')].map((line) => ({
    text: line.textContent, shown: line.checkVisibility(), href: line.querySelector('a')?.href,
  })));
  if (lines.length !== 1) return { found: [`${lines.length} lines for the latest release, not 1`] };
  const [{ text, shown, href }] = lines;
  if (!text) return { text, found: shown ? ['the empty line for the latest release is not hidden'] : [] };
  const version = RELEASE_LINE.exec(text)?.[1];
  const found = [];
  if (!version) found.push(`the latest release's line looks wrong: ${JSON.stringify(text)}`);
  if (!shown) found.push('the latest release is filled in but hidden');
  if (version && href !== `https://github.com/iskorka-app/iskorka/releases/tag/v${version}`) found.push(`"What’s new" of ${version} leads to ${href}`);
  return { text, found };
}

const browser = await chromium.launch(process.env.SHELL_EXE ? { executablePath: process.env.SHELL_EXE } : {});
try {
  const tab = await browser.newPage({ viewport: { width: WIDTHS[0], height: 900 } });
  // The Copy button writes here instead of to any clipboard.
  await tab.addInitScript(() => {
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: async (text) => { window.copiedText = text; } } });
  });
  watch(tab);
  const releaseLines = [];
  for (const page of PAGES) {
    await tab.goto(`${origin}/${page.path}`);
    await tab.evaluate(() => document.fonts.ready);
    const fonts = await tab.evaluate(() => [...document.fonts].map((font) => `${font.family} ${font.status}`));
    for (const font of fonts) if (!font.endsWith('loaded')) problems.push(`font not loaded on ${page.name}: ${font}`);
    for (const width of WIDTHS) {
      await tab.setViewportSize({ width, height: 900 });
      await tab.waitForTimeout(SETTLE_MS);
      await tab.waitForFunction(() => [...document.images].every((image) => image.complete), null, { timeout: VIDEO_LOAD_MS })
        .catch(() => problems.push(`images still loading on ${page.name} at ${width}px`));
      const overflow = await tab.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      if (overflow > 0) problems.push(`horizontal overflow of ${overflow}px on ${page.name} at ${width}px`);
      const broken = await tab.evaluate(() => [...document.images].filter((image) => image.complete && image.naturalWidth === 0).map((image) => image.src));
      for (const src of broken) problems.push(`image not decoded on ${page.name} at ${width}px: ${src}`);
      const clipped = await tab.locator('#install-command').evaluate((code) => code.scrollWidth - code.clientWidth);
      if (clipped > 0) problems.push(`install command cut off by ${clipped}px on ${page.name} at ${width}px`);
      // Side by side, the install command and the button next to it are one row of controls: one height.
      const controls = await tab.evaluate(() => {
        const command = document.querySelector('.cmd')?.getBoundingClientRect();
        const button = document.querySelector('.cmd')?.closest('.actions, .cta')?.querySelector('.btn')?.getBoundingClientRect();
        return command && button ? { command: command.height, button: button.height, sameRow: Math.abs(command.top - button.top) < 1 } : null;
      });
      if (controls?.sameRow && Math.abs(controls.command - controls.button) > 0.5) {
        problems.push(`install command and button differ in height on ${page.name} at ${width}px: ${controls.command} vs ${controls.button}`);
      }
      const file = path.join(outDir, `site-${page.name}-${width}.png`);
      await tab.screenshot({ path: file, fullPage: true });
      log('screenshot_written', { page: page.name, width, path: file });
    }
    for (const width of NAV_WIDTHS) {
      await tab.setViewportSize({ width, height: 900 });
      await tab.goto(`${origin}/${page.path}`);
      await tab.evaluate(() => document.fonts.ready);
      const shown = await reachableNavLinks(tab);
      const expected = width <= PHONE_MAX ? ['mark', ...NAV_LINKS.filter((name) => name !== 'GitHub')] : NAV_LINKS;
      const names = shown.map((link) => link.name);
      if (names.join() !== expected.join()) problems.push(`header links on ${page.name} at ${width}px: ${names.join(', ')}; expected ${expected.join(', ')}`);
      const toRepository = shown.filter((link) => link.href === REPOSITORY).length;
      if (toRepository !== 1) problems.push(`${toRepository} header links to the repository on ${page.name} at ${width}px, not 1`);
      const overflow = await tab.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      if (overflow > 0) problems.push(`header overflows by ${overflow}px on ${page.name} at ${width}px`);
    }
    const command = (await tab.locator('#install-command').textContent()) ?? '';
    if (!INSTALL_COMMAND.test(command)) problems.push(`install command on ${page.name} looks wrong: ${command}`);
    for (const problem of await previewProblems(tab, command)) problems.push(`link preview of ${page.name}: ${problem}`);
    const release = await releaseLine(tab);
    for (const problem of release.found) problems.push(`${page.name}: ${problem}`);
    releaseLines.push(release.text);
    const links = await brokenLinks(tab);
    for (const link of links) problems.push(`broken link on ${page.name}: ${link}`);
    log('page_checked', { page: page.name, fonts, brokenLinks: links, release: release.text });
  }
  if (new Set(releaseLines).size !== 1) problems.push(`the pages name different releases: ${JSON.stringify(releaseLines)}`);
  // Links to the old .html address are already out there, so it still has to open.
  const oldAddress = await tab.evaluate(async () => (await fetch('/features.html')).status);
  if (oldAddress !== 200) problems.push(`/features.html answers ${oldAddress}`);
  log('old_address', { path: '/features.html', status: oldAddress });

  // The Copy button and the carousel are checked on the landing.
  await tab.goto(`${origin}/`);
  const command = (await tab.locator('#install-command').textContent()) ?? '';
  await tab.getByRole('button', { name: 'Copy' }).click();
  const copied = await tab.evaluate(() => window.copiedText);
  if (copied !== command) problems.push(`Copy put ${JSON.stringify(copied)} instead of the command`);
  const copyLabel = await tab.locator('button[data-copy]').textContent();
  if (copyLabel !== 'Copied') problems.push(`Copy button says ${JSON.stringify(copyLabel)} after a click`);
  const script = await tab.evaluate(async () => {
    const response = await fetch('install.sh');
    return { status: response.status, type: response.headers.get('content-type'), start: (await response.text()).slice(0, 9) };
  });
  if (script.status !== 200 || script.start !== '#!/bin/sh') problems.push(`install.sh not served as the script: ${JSON.stringify(script)}`);
  log('install_command', { command, copied, copyLabel, script });

  // The carousel. Its videos load only once the block comes near, so it is scrolled to with the pointer out of the way.
  await tab.mouse.move(0, 0);
  await tab.locator('#ecosystems').scrollIntoViewIfNeeded();
  await tab.waitForFunction(
    () => [...document.querySelectorAll('video.slide')].every((video) => video.readyState >= 1 || video.networkState === HTMLMediaElement.NETWORK_NO_SOURCE),
    null,
    { timeout: VIDEO_LOAD_MS },
  ).catch(() => problems.push(`carousel videos not loaded after ${VIDEO_LOAD_MS} ms`));
  const videos = (await tab.evaluate(() => Promise.all([...document.querySelectorAll('.eco .slide')].map(async (slide, index) => {
    if (!(slide instanceof HTMLVideoElement)) return null;
    const button = document.querySelector(`.eco button[data-slide="${index}"]`);
    const poster = await new Promise((resolve) => {
      const image = new Image();
      image.onload = () => resolve(image.naturalWidth);
      image.onerror = () => resolve(0);
      image.src = slide.poster;
    });
    const tick = parseFloat(getComputedStyle(button).getPropertyValue('--tick'));
    // Every source on its own: the browser plays only the first it can, and the other is some browser's only one.
    const sources = await Promise.all([...slide.querySelectorAll('source')].map((source) => new Promise((resolve) => {
      const probe = document.createElement('video');
      probe.muted = true;
      probe.preload = 'metadata';
      probe.onloadedmetadata = () => resolve({ src: source.src, width: probe.videoWidth, height: probe.videoHeight, duration: probe.duration });
      probe.onerror = () => resolve({ src: source.src, error: probe.error?.code });
      probe.src = source.src;
    })));
    return { index, src: slide.currentSrc, width: slide.videoWidth, height: slide.videoHeight, duration: slide.duration, tick, poster, sources };
  })))).filter(Boolean);
  for (const video of videos) {
    if (video.width !== SLIDE.width || video.height !== SLIDE.height) problems.push(`video of slide ${video.index} is ${video.width}x${video.height}: ${video.src}`);
    if (!(Math.abs(video.tick - video.duration) <= DURATION_SLACK_S)) problems.push(`bar of slide ${video.index} lasts ${video.tick}s, its video ${video.duration}s`);
    if (video.poster !== SLIDE.width) problems.push(`poster of slide ${video.index} not decoded at ${SLIDE.width}px`);
    for (const source of video.sources) {
      const sameSize = source.width === SLIDE.width && source.height === SLIDE.height;
      if (!sameSize || !(Math.abs(source.duration - video.duration) <= SOURCE_SLACK_S)) problems.push(`source differs from the video it stands in for: ${JSON.stringify(source)}`);
    }
  }
  log('carousel_videos', { videos });

  const playing = (index) => tab.waitForFunction((i) => {
    const video = document.querySelectorAll('.eco .slide')[i];
    return !video.paused && video.currentTime > 0.3;
  }, index, { timeout: PLAYING_MS }).then(() => true, () => false);
  const activeBarSeconds = () => tab.evaluate(() => parseFloat(getComputedStyle(document.querySelector('.eco button[aria-pressed="true"] .tick')).animationDuration));
  const isHeld = () => tab.evaluate(() => document.querySelector('.eco').classList.contains('paused'));
  const durationOf = (index) => videos.find((video) => video.index === index)?.duration;

  if (!(await playing(0))) problems.push('the first video does not play once the carousel is on screen');
  const firstBar = await activeBarSeconds();
  if (!(Math.abs(firstBar - durationOf(0)) <= DURATION_SLACK_S)) problems.push(`the running bar lasts ${firstBar}s, its video ${durationOf(0)}s`);

  await tab.locator('.eco button[data-slide="2"]').click();
  if (!(await playing(2))) problems.push('a click on a language does not start its video');
  if (!(await isHeld())) problems.push('the bar runs on under the pointer');
  await tab.mouse.move(0, 0);
  await tab.evaluate(() => document.activeElement?.blur());
  if (await isHeld()) problems.push('the bar stays paused after the pointer and the focus left');

  // Jump the bar to its last 100 ms rather than wait out a 30 s video.
  await tab.evaluate(() => {
    const [animation] = document.querySelector('.eco button[aria-pressed="true"] .tick').getAnimations();
    animation.currentTime = animation.effect.getTiming().duration - 100;
  });
  const advanced = await tab.waitForFunction(() => document.querySelector('.eco button[data-slide="3"]').getAttribute('aria-pressed') === 'true', null, { timeout: 2000 }).then(() => true, () => false);
  if (!advanced) problems.push('the end of the bar does not move on to the next slide');
  else if (!(await playing(3))) problems.push('the next video does not play after the bar ends');

  await tab.locator('.eco button[data-slide="1"]').click();
  const stillBar = await activeBarSeconds();
  if (stillBar !== STILL_TICK_S) problems.push(`the screenshot's bar lasts ${stillBar}s, not ${STILL_TICK_S}s`);
  const allPaused = await tab.evaluate(() => [...document.querySelectorAll('video.slide')].every((video) => video.paused));
  if (!allPaused) problems.push('a video plays while the screenshot is shown');
  log('carousel_motion', { firstBar, advanced, stillBar, allPaused });

  // The Features page's recordings: each keeps its row's height before it loads, its poster and each source match the
  // size it declares, and one plays once scrolled to and pauses once scrolled away.
  await tab.goto(`${origin}/features`);
  await tab.mouse.move(0, 0);
  const clips = await tab.evaluate(() => Promise.all([...document.querySelectorAll('video.clip')].map(async (video) => {
    const box = video.getBoundingClientRect();
    const poster = await new Promise((resolve) => {
      const image = new Image();
      image.onload = () => resolve({ width: image.naturalWidth, height: image.naturalHeight });
      image.onerror = () => resolve(null);
      image.src = video.poster;
    });
    const sources = await Promise.all([...video.querySelectorAll('source')].map((source) => new Promise((resolve) => {
      const probe = document.createElement('video');
      probe.muted = true;
      probe.preload = 'metadata';
      probe.onloadedmetadata = () => resolve({ src: source.src, width: probe.videoWidth, height: probe.videoHeight, duration: probe.duration });
      probe.onerror = () => resolve({ src: source.src, error: probe.error?.code });
      probe.src = source.src;
    })));
    return { row: video.closest('section')?.id, width: video.width, height: video.height, boxRatio: box.height / box.width, loop: video.loop, muted: video.muted, poster, sources };
  })));
  for (const clip of clips) {
    if (!(Math.abs(clip.boxRatio - clip.height / clip.width) < 0.01)) problems.push(`recording in ${clip.row} does not keep its height: box ${clip.boxRatio}, declared ${clip.height / clip.width}`);
    if (!clip.loop || !clip.muted) problems.push(`recording in ${clip.row} is not a muted loop`);
    if (clip.poster?.width !== clip.width || clip.poster?.height !== clip.height) problems.push(`poster in ${clip.row} is ${JSON.stringify(clip.poster)}, not ${clip.width}x${clip.height}`);
    for (const source of clip.sources) {
      if (source.width !== clip.width || source.height !== clip.height || !(source.duration > 0)) problems.push(`source in ${clip.row} does not match: ${JSON.stringify(source)}`);
    }
  }
  const clipPlaying = (row) => tab.waitForFunction((id) => {
    const video = document.querySelector(`#${id} video.clip`);
    return !video.paused && video.currentTime > 0.3;
  }, row, { timeout: PLAYING_MS }).then(() => true, () => false);
  const clipRow = clips[0]?.row;
  let clipPlays = false;
  let clipPausesAway = false;
  if (clipRow) {
    await tab.locator(`#${clipRow} video.clip`).scrollIntoViewIfNeeded();
    clipPlays = await clipPlaying(clipRow);
    if (!clipPlays) problems.push(`the recording in ${clipRow} does not play once on screen`);
    await tab.locator('#free').scrollIntoViewIfNeeded();
    clipPausesAway = await tab.waitForFunction((id) => document.querySelector(`#${id} video.clip`).paused, clipRow, { timeout: 2000 }).then(() => true, () => false);
    if (!clipPausesAway) problems.push(`the recording in ${clipRow} plays on after scrolling away`);
  }
  log('features_clips', { clips, clipRow, clipPlays, clipPausesAway });

  // With reduced motion the videos never load: each shows its poster, the last frame.
  const still = await browser.newPage({ viewport: { width: WIDTHS[0], height: 900 }, reducedMotion: 'reduce' });
  watch(still);
  const mediaRequests = [];
  still.on('request', (request) => isMedia(request.url()) && mediaRequests.push(request.url()));
  await still.goto(`${origin}/`);
  await still.locator('#ecosystems').scrollIntoViewIfNeeded();
  await still.waitForTimeout(SETTLE_MS * 2);
  const quiet = await still.evaluate(() => [...document.querySelectorAll('video.slide')].every((video) => video.paused && video.readyState === 0));
  if (!quiet || mediaRequests.length) problems.push(`with reduced motion a video loads or plays: ${JSON.stringify(mediaRequests)}`);
  log('carousel_reduced_motion', { quiet, mediaRequests });
  // The same on Features, past every recording.
  await still.goto(`${origin}/features`);
  for (const video of await still.locator('video.clip').all()) await video.scrollIntoViewIfNeeded();
  await still.waitForTimeout(SETTLE_MS * 2);
  const clipsQuiet = await still.evaluate(() => [...document.querySelectorAll('video.clip')].every((video) => video.paused && video.readyState === 0));
  if (!clipsQuiet || mediaRequests.length) problems.push(`with reduced motion a Features recording loads or plays: ${JSON.stringify(mediaRequests)}`);
  log('features_reduced_motion', { clipsQuiet, mediaRequests });
  await still.close();
} finally {
  await browser.close();
  await new Promise((resolve) => server.close(resolve));
}
log('check_finished', { status: problems.length ? 'failed' : 'passed', problems });
process.exitCode = problems.length ? 1 : 0;
