import react from '@vitejs/plugin-react';
import { defineConfig } from 'electron-vite';

import { editorTypes } from './build/editor-types.ts';
import { runnerPage } from './build/runner-page.ts';
import { thirdPartyNotices } from './build/third-party-notices.ts';

// Non-standard port, checked free with `lsof` on 2026-11-23 (3000/5173 & co. are
// taken by other projects). strictPort makes a clash fail loudly.
const DEV_SERVER_PORT = 23871;

// Workspace packages are TypeScript sources and get bundled into the main
// build; everything else (notably oxc's native bindings) stays external and is
// loaded from node_modules at runtime.
const WORKSPACE_PACKAGES = ['@iskorka/engine-js', '@iskorka/engine-protocol', '@iskorka/engine-gleam'];

export default defineConfig({
  main: {
    plugins: [runnerPage(), thirdPartyNotices()],
    build: { externalizeDeps: { exclude: WORKSPACE_PACKAGES } },
  },
  preload: {
    build: {
      // A sandboxed preload cannot be an ES module, nor require a chunk: the
      // two preloads share no module.
      rolldownOptions: {
        input: { index: 'src/preload/index.ts', runner: 'src/preload/runner.ts' },
        output: { format: 'cjs', entryFileNames: '[name].cjs' },
      },
    },
  },
  renderer: {
    plugins: [react(), editorTypes()],
    server: { port: DEV_SERVER_PORT, strictPort: true },
    worker: { format: 'es' },
  },
});
