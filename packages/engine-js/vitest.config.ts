import { defineConfig } from 'vitest/config';

// The tests here start workers, utility processes and esbuild, and a shared
// CI runner can stall them all for seconds at once: on macOS, run
// 45592105917 (2026-11-25), four tests in four files lost ~8 s in the same
// second and three of them hit vitest's default of 5 s. A test that hangs
// still fails, only later.
export default defineConfig({ test: { testTimeout: 20_000 } });
