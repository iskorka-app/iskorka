import { defineConfig } from 'vitest/config';

// The package tests build their fixtures with the native gleam, which runs
// erlc beside the other files' tests: on a busy machine a compile without
// the stdlib cache took 8 s alongside them (2026-12-18) against vitest's
// default of 5 s. A test that hangs still fails, only later.
export default defineConfig({
  test: {
    globalSetup: ['test/global-setup.ts'],
    testTimeout: 20_000,
  },
});
