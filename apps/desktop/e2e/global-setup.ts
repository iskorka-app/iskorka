import { execFileSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const MAIN_DIRECTORY = fileURLToPath(new URL('../out/main', import.meta.url));

/**
 * Fails the run when the built main does not parse. Electron answers such a
 * main with a modal error dialog at every launch, on the user's screen even
 * for an invisible test window (2026-11-25: a second `require` declaration in
 * the bundle showed one per launch).
 */
export function checkBuiltMainParses(): void {
  const chunks = path.join(MAIN_DIRECTORY, 'chunks');
  const files = [path.join(MAIN_DIRECTORY, 'index.js'), ...readdirSync(chunks).map((name) => path.join(chunks, name))];
  for (const file of files) execFileSync(process.execPath, ['--check', file], { stdio: 'pipe' });
}

/** The host's native gleam, which installs Gleam tabs' packages in an unpackaged app: fetched once, then found in place. */
function fetchGleam(): void {
  execFileSync(process.execPath, [fileURLToPath(new URL('../../../scripts/fetch-gleam.mjs', import.meta.url))], { stdio: ['ignore', 'ignore', 'inherit'] });
}

export default function globalSetup(): void {
  checkBuiltMainParses();
  fetchGleam();
}
