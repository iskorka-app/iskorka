import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

// The host's native gleam, which the package tests build their fixtures with:
// fetched once, then found in place.
export default function setup(): void {
  execFileSync(process.execPath, [fileURLToPath(new URL('../../../scripts/fetch-gleam.mjs', import.meta.url))], { stdio: ['ignore', 'ignore', 'inherit'] });
}
