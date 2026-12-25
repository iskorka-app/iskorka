#!/usr/bin/env node
/**
 * Script: serve the static site locally, never cached.
 *
 * Created: 2026-12-02
 * Last updated: 2026-12-25 (another folder as the second argument, for a copy with the release line filled)
 * Status: active
 *
 * Purpose:
 *   Serve apps/site/public on 127.0.0.1 for a look in a browser, with Cache-Control: no-store, so a reload always
 *   shows the files on disk. Like GitHub Pages, /features serves features.html.
 *
 * Context:
 *   Pictures and videos are replaced under the same names when they are retaken. Python's http.server lets the
 *   browser keep the old ones for hours; the recordings, which the page loads only once scrolled near, are not even
 *   refetched by a hard reload. This server answers Range requests too, as real hosts do, so videos play in Safari.
 *
 * When to use:
 *   To look at the site while working on it.
 * When not to use:
 *   Not for hosting: it is a local preview with no caching on purpose. check.mjs runs its own server.
 *
 * Inputs:
 *   - apps/site/public
 *   - the port, as the first argument (default 23471); check it is free first
 *   - the folder to serve, as the second argument (default apps/site/public)
 * Outputs:
 *   - a line with the address on stdout, then one line per failed request
 * Side effects:
 *   - Listens on 127.0.0.1:<port> until stopped with Ctrl+C
 * Safety / idempotency:
 *   Read-only for the site; reachable only from this machine.
 *
 * Usage:
 *   lsof -i :23471
 *   node apps/site/scripts/serve.mjs 23471
 *
 * Related:
 *   - apps/site/README.md (Run it locally), apps/site/scripts/check.mjs
 */

import { createReadStream, existsSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DEFAULT_PORT = 23471;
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

const port = Number(process.argv[2] ?? DEFAULT_PORT);
const root = path.resolve(process.argv[3] ?? path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'public'));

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
    // A malformed escape such as %E0%A4%A: a bad request, not a reason for the server to stop.
    response.writeHead(400).end();
    return;
  }
  const file = fileInRoot(pathname);
  if (!file || !existsSync(file) || !statSync(file).isFile()) {
    console.log(`${new Date().toISOString()} 404 ${pathname}`);
    response.writeHead(404).end();
    return;
  }
  const { size } = statSync(file);
  const headers = { 'content-type': TYPES[path.extname(file)] ?? 'application/octet-stream', 'accept-ranges': 'bytes', 'cache-control': 'no-store' };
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

server.on('error', (error) => {
  console.error(`${new Date().toISOString()} cannot listen on 127.0.0.1:${port}: ${error.message}`);
  process.exit(1);
});
server.listen(port, '127.0.0.1', () => {
  console.log(`${new Date().toISOString()} serving ${root} at http://127.0.0.1:${port} (not cached; Ctrl+C stops)`);
});
