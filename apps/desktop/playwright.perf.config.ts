import { defineConfig } from '@playwright/test';

const PERF_TEST_TIMEOUT_MS = 300_000;

// Perf suite only (pnpm perf). Drives the built app like the e2e tests do,
// with invisible windows, one scenario at a time.
export default defineConfig({
  testDir: './perf',
  testMatch: '**/*.perf.ts',
  timeout: PERF_TEST_TIMEOUT_MS,
  fullyParallel: false,
  workers: 1,
  reporter: [['list']],
  outputDir: 'test-results/perf',
  globalSetup: './perf/global-setup.ts',
  globalTeardown: './perf/global-teardown.ts',
});
