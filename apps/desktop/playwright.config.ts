import { defineConfig } from '@playwright/test';

const E2E_TIMEOUT_MS = 60_000;

// E2E drives the built app (`pnpm build` first), never the dev server, so the
// tests do not depend on a port and run with the production CSP.
export default defineConfig({
  testDir: './e2e',
  timeout: E2E_TIMEOUT_MS,
  fullyParallel: false,
  workers: 1,
  reporter: [['list'], ['html', { open: 'never' }]],
  outputDir: 'test-results',
  globalSetup: './e2e/global-setup.ts',
});
