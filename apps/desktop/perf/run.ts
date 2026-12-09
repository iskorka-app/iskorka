import path from 'node:path';
import { fileURLToPath } from 'node:url';

import type { PerfRunOptions } from '@iskorka/perf-kit';

// One app perf run spans several Playwright worker processes; globalSetup
// names it and globalTeardown reports it once.
export const APP_PERF_RUN: PerfRunOptions = {
  suite: 'app',
  baselinePath: fileURLToPath(new URL('./perf-baseline.json', import.meta.url)),
  repositoryRoot: path.resolve(fileURLToPath(new URL('../../..', import.meta.url))),
};

export const RUN_ID_ENV = 'ISKORKA_PERF_RUN_ID';
export const STARTED_AT_ENV = 'ISKORKA_PERF_STARTED_AT';
