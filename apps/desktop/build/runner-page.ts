import path from 'node:path';

import { build } from 'vite';
import type { Plugin } from 'vite';

import { RUNNER_HOST_FILE, RUNNER_RUNTIME_FILE, RUNNER_WATCHDOG_FILE } from '../src/shared/runner.ts';

// The Browser environment's page: its runtime and the loop guard's
// watchdog, built for a page (ES modules, nothing of Node) into
// out/runner next to the main build, which serves them on the runner scheme
// (src/main/runner-pages.ts). A plugin of the main build, so `electron-vite
// dev` builds them too: the page is never served by the renderer's dev server.

/** Where the page's files go, under the app's root (the main build's Vite root). */
export const RUNNER_OUT_DIRECTORY = 'out/runner';
// The serializer uses node:util's type checks; the page gets brand checks instead.
const UTIL_TYPES = '../../packages/engine-js/src/runtime/util-types.ts';

export function runnerPage(): Plugin {
  // The config is bundled before it runs, so paths come from the resolved root, not from this file.
  let appRoot = process.cwd();
  return {
    name: 'iskorka-runner-page',
    apply: 'build',
    configResolved(config) {
      appRoot = config.root;
    },
    async buildStart() {
      await build({
        configFile: false,
        root: appRoot,
        logLevel: 'warn',
        resolve: { alias: { 'node:util': path.resolve(appRoot, UTIL_TYPES) } },
        build: {
          outDir: path.resolve(appRoot, RUNNER_OUT_DIRECTORY),
          emptyOutDir: true,
          copyPublicDir: false,
          target: 'esnext',
          minify: false,
          lib: {
            entry: {
              [path.parse(RUNNER_HOST_FILE).name]: 'src/runner/frame-host.ts',
              [path.parse(RUNNER_RUNTIME_FILE).name]: 'src/runner/run-page.ts',
              [path.parse(RUNNER_WATCHDOG_FILE).name]: 'src/runner/watchdog.ts',
            },
            formats: ['es'],
            fileName: (_format, name) => `${name}.js`,
          },
        },
      });
    },
  };
}
