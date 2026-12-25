#!/usr/bin/env node
/**
 * Script: write the latest release's version and date into the site's pages.
 *
 * Created: 2026-12-25
 * Status: active
 *
 * Purpose:
 *   Fill the empty <p class="install-note" data-latest-release hidden></p> of the landing and Features with
 *   "Version 0.5.0, December 25, 2026. What’s new", linked to that release's notes, and show it.
 *
 * Context / why this exists:
 *   A version typed into the pages by hand goes stale with the next release. The site workflow runs this on its own
 *   checkout before the check and the deploy. In the repository the line stays empty and hidden.
 *
 * When to use:
 *   The site workflow; by hand, on a copy of public/, to see the line locally.
 * When not to use:
 *   Not on the public/ you commit from: it would put the version into the source.
 *
 * Inputs:
 *   - <folder>: a copy of apps/site/public
 *   - the latest published release of iskorka-app/iskorka, from GitHub's API
 *   - GH_TOKEN: optional, only raises the API's rate limit; never printed
 * Outputs:
 *   - index.html and features.html in <folder>, changed in place; log lines on stdout
 *   - exit code 1, with no page changed, if the release cannot be read or a page has no single empty line for it
 * Side effects:
 *   - One read from api.github.com, up to 3 tries
 * Safety / idempotency:
 *   Both pages are prepared before either is written. A second run on the same folder fails: the line is filled.
 *
 * Usage:
 *   cp -R apps/site/public /tmp/site-preview
 *   node apps/site/scripts/stamp-release.mjs /tmp/site-preview
 *   node apps/site/scripts/serve.mjs 23471 /tmp/site-preview
 *
 * Related:
 *   - .github/workflows/site.yml, apps/site/README.md, apps/site/scripts/check.mjs
 */
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

const REPO = 'iskorka-app/iskorka';
const PAGES = ['index.html', 'features.html'];
const EMPTY_LINE = '<p class="install-note" data-latest-release hidden></p>';
const TRIES = 3;
const RETRY_MS = 2_000;
const TIMEOUT_MS = 15_000;

function log(event, data = {}) {
  console.log(JSON.stringify({ ts: new Date().toISOString(), event, ...data }));
}

async function latestRelease() {
  const headers = { accept: 'application/vnd.github+json' };
  if (process.env.GH_TOKEN) headers.authorization = `Bearer ${process.env.GH_TOKEN}`;
  for (let attempt = 1; ; attempt += 1) {
    try {
      const response = await fetch(`https://api.github.com/repos/${REPO}/releases/latest`, { headers, signal: AbortSignal.timeout(TIMEOUT_MS) });
      if (!response.ok) throw new Error(`GitHub answered ${response.status}`);
      return await response.json();
    } catch (error) {
      log('release_read_failed', { attempt, error: error.message });
      if (attempt === TRIES) throw error;
      await sleep(RETRY_MS * attempt);
    }
  }
}

/** The filled line. The values go into HTML, so only a plain version and a real date get through. */
function releaseLine({ tag_name: tag, published_at: publishedAt }) {
  const version = /^v(\d+\.\d+\.\d+)$/.exec(tag ?? '')?.[1];
  if (!version) throw new Error(`unexpected release tag: ${JSON.stringify(tag)}`);
  const published = new Date(publishedAt ?? '');
  if (Number.isNaN(published.getTime())) throw new Error(`unexpected release date: ${JSON.stringify(publishedAt)}`);
  const day = published.toISOString().slice(0, 10);
  const date = published.toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric', timeZone: 'UTC' });
  return `<p class="install-note" data-latest-release>Version ${version}, <time datetime="${day}">${date}</time>. <a href="https://github.com/${REPO}/releases/tag/${tag}">What’s new</a></p>`;
}

const [folder] = process.argv.slice(2);
if (!folder) {
  console.error('usage: node apps/site/scripts/stamp-release.mjs <copy of apps/site/public>');
  process.exit(2);
}
try {
  const line = releaseLine(await latestRelease());
  const pages = PAGES.map((name) => {
    const file = path.join(folder, name);
    const parts = readFileSync(file, 'utf8').split(EMPTY_LINE);
    if (parts.length !== 2) throw new Error(`${file} has ${parts.length - 1} empty lines for the release, not 1`);
    return { file, html: parts.join(line) };
  });
  for (const { file, html } of pages) writeFileSync(file, html);
  log('pages_stamped', { files: pages.map(({ file }) => file), line });
} catch (error) {
  log('stamp_failed', { error: error.message });
  process.exit(1);
}
