import { assertHealthy, finishPerfRun } from '@iskorka/perf-kit';

import { APP_PERF_RUN, RUN_ID_ENV, STARTED_AT_ENV } from './run.ts';

export default function globalTeardown(): void {
  const runId = process.env[RUN_ID_ENV];
  if (!runId) throw new Error('perf run id is missing; globalSetup did not run');
  assertHealthy(finishPerfRun(APP_PERF_RUN, runId, process.env[STARTED_AT_ENV] ?? new Date().toISOString()));
}
