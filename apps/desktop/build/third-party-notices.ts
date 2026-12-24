import { execFile } from 'node:child_process';
import path from 'node:path';
import { promisify } from 'node:util';

import type { Plugin } from 'vite';

import { THIRD_PARTY_NOTICES_FILE } from '../src/shared/about.ts';
import { editorTypePackages } from './editor-types.ts';

// The third-party notices of Settings → About: every package and file the
// app ships from others, with its license text. The repository's script
// writes them into out/ beside the builds; main reads the file from there
// (src/main/about.ts) and electron-builder packs it with out/**. A plugin of
// the main build, so `electron-vite dev` writes it too.

/** Where the notices go, under the app's root (the main build's Vite root). */
export const NOTICES_OUT_PATH = path.join('out', THIRD_PARTY_NOTICES_FILE);
/** The generator, from the app's root. */
const GENERATOR = '../../scripts/generate-third-party-notices.mjs';

const execFileAsync = promisify(execFile);

/** The generator's reason from its JSON log, as plain lines: pnpm cuts a long line at the terminal's width. */
function failureReason(stderr: string): string {
  const messages = stderr.split('\n').flatMap((line) => {
    try {
      const { message } = JSON.parse(line) as { message?: string };
      return message ? [message] : [];
    } catch {
      return [];
    }
  });
  return messages.length > 0 ? messages.join('\n') : stderr;
}

export function thirdPartyNotices(): Plugin {
  // The config is bundled before it runs, so paths come from the resolved root, not from this file.
  let appRoot = process.cwd();
  // Once per process: in watch mode the main build runs again on every save, and the dependencies stay as they were.
  let written = false;
  return {
    name: 'iskorka-third-party-notices',
    apply: 'build',
    configResolved(config) {
      appRoot = config.root;
    },
    async buildStart() {
      if (written) return;
      // The editor's typings are bundled into the renderer from development dependencies.
      const bundled = editorTypePackages().flatMap((directory) => ['--bundled', directory]);
      const args = [path.resolve(appRoot, GENERATOR), '--app', appRoot, '--out', path.resolve(appRoot, NOTICES_OUT_PATH), ...bundled];
      try {
        await execFileAsync(process.execPath, args, { cwd: appRoot, encoding: 'utf8' });
      } catch (error) {
        // The generator logs why it failed on stderr; the build shows that, not only the exit code.
        const stderr = typeof error === 'object' && error !== null && 'stderr' in error ? String(error.stderr) : '';
        throw new Error(`cannot write the third-party notices${stderr ? `:\n${failureReason(stderr)}` : ''}`, { cause: error });
      }
      written = true;
    },
  };
}
