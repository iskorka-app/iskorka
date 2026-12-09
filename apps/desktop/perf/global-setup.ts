import { createRunId } from '@iskorka/perf-kit';

import { checkBuiltMainParses } from '../e2e/global-setup.ts';
import { RUN_ID_ENV, STARTED_AT_ENV } from './run.ts';

// Environment set here reaches every worker of the run.
export default function globalSetup(): void {
  checkBuiltMainParses();
  process.env[RUN_ID_ENV] = createRunId();
  process.env[STARTED_AT_ENV] = new Date().toISOString();
}
