import { execSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';

// Shared reporting for the perf suites (engine micro-benchmarks and app
// scenarios).
// Each run writes perf-results/<suite>/<run-id>.json and compares medians with
// a committed baseline for the same platform.

/** `%` is CPU use as a share of one core, as Electron's process metrics report it. */
export type PerfUnit = 'ms' | 'MiB' | '%';

export interface PerfMetric {
  name: string;
  unit: PerfUnit;
  samples: number[];
  /** Hard limit for the median, if the suite sets one. */
  budget?: number;
  /** What the load was, for a reader of the results. */
  note?: string;
}

export interface MetricResult {
  name: string;
  unit: PerfUnit;
  median: number;
  p95: number;
  max: number;
  samples: number[];
  baseline?: number;
  budget?: number;
  note?: string;
  regression: boolean;
  overBudget: boolean;
}

export interface PerfRunOptions {
  suite: string;
  /** perf-baseline.json of this suite, keyed by platform. */
  baselinePath: string;
  /** Repository root; results go to perf-results/<suite>/. */
  repositoryRoot: string;
}

export interface PerfSummary {
  runId: string;
  resultsPath: string;
  results: MetricResult[];
  regressions: MetricResult[];
  overBudget: MetricResult[];
}

/** A metric regresses only when it is worse both relatively and absolutely, so noise on small numbers does not fail a run. */
export const RELATIVE_TOLERANCE = 0.25;
export const ABSOLUTE_FLOOR: Record<PerfUnit, number> = { ms: 5, MiB: 10, '%': 2 };

type Baseline = Record<string, Record<string, number>>;

export function platformKey(): string {
  return `${process.platform}-${process.arch}`;
}

function percentile(sorted: readonly number[], fraction: number): number {
  if (sorted.length === 0) return Number.NaN;
  const index = Math.min(sorted.length - 1, Math.ceil(fraction * sorted.length) - 1);
  return sorted[Math.max(0, index)] as number;
}

export function summarize(metric: PerfMetric, baseline: number | undefined): MetricResult {
  const sorted = [...metric.samples].sort((a, b) => a - b);
  const median = percentile(sorted, 0.5);
  const regression =
    baseline !== undefined && median > baseline * (1 + RELATIVE_TOLERANCE) && median - baseline > ABSOLUTE_FLOOR[metric.unit];
  return {
    name: metric.name,
    unit: metric.unit,
    median,
    p95: percentile(sorted, 0.95),
    max: sorted.at(-1) ?? Number.NaN,
    samples: metric.samples,
    ...(baseline !== undefined ? { baseline } : {}),
    ...(metric.budget !== undefined ? { budget: metric.budget } : {}),
    ...(metric.note ? { note: metric.note } : {}),
    regression,
    overBudget: metric.budget !== undefined && median > metric.budget,
  };
}

function readBaseline(file: string): Baseline {
  return existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as Baseline) : {};
}

function writeAtomically(file: string, content: string): void {
  mkdirSync(path.dirname(file), { recursive: true });
  const temporary = `${file}.tmp`;
  writeFileSync(temporary, content);
  renameSync(temporary, file);
}

function gitSha(cwd: string): string {
  try {
    return execSync('git rev-parse --short HEAD', { cwd, encoding: 'utf8' }).trim();
  } catch {
    return 'unknown';
  }
}

const format = (value: number | undefined): string => (value === undefined || Number.isNaN(value) ? '—' : value.toFixed(1));

function printTable(suite: string, runId: string, results: MetricResult[]): void {
  console.info(`\nperf ${suite} · run ${runId} · ${platformKey()}`);
  console.info('metric | median | p95 | max | baseline | budget | status');
  for (const result of results) {
    const status = result.overBudget ? 'OVER BUDGET' : result.regression ? 'REGRESSION' : 'ok';
    console.info(
      `${result.name} | ${format(result.median)} ${result.unit} | ${format(result.p95)} | ${format(result.max)} | ${format(result.baseline)} | ${format(result.budget)} | ${status}`,
    );
  }
}

export function createRunId(date = new Date()): string {
  const stamp = date.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, '').replace('T', '-');
  return `${stamp}-${randomBytes(3).toString('hex')}`;
}

function pendingPath(options: PerfRunOptions, runId: string): string {
  return path.join(options.repositoryRoot, 'perf-results', options.suite, `${runId}.pending.jsonl`);
}

/**
 * Appends metrics of one run to a pending file, so a run spread over several
 * processes (Playwright restarts its worker after a failing test) still ends
 * with one report from finishPerfRun.
 */
export function createPerfRecorder(options: PerfRunOptions, runId: string): (metric: PerfMetric) => void {
  const file = pendingPath(options, runId);
  mkdirSync(path.dirname(file), { recursive: true });
  return (metric) => appendFileSync(file, `${JSON.stringify(metric)}\n`);
}

export function finishPerfRun(options: PerfRunOptions, runId: string, startedAt: string): PerfSummary {
  const pending = pendingPath(options, runId);
  const metrics: PerfMetric[] = existsSync(pending)
    ? readFileSync(pending, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line) as PerfMetric)
    : [];
  const baselines = readBaseline(options.baselinePath);
  const platformBaseline = baselines[platformKey()] ?? {};
  const results = metrics.map((metric) => summarize(metric, platformBaseline[metric.name]));
  const resultsPath = path.join(options.repositoryRoot, 'perf-results', options.suite, `${runId}.json`);
  writeAtomically(
    resultsPath,
    JSON.stringify(
      {
        suite: options.suite,
        runId,
        startedAt,
        finishedAt: new Date().toISOString(),
        gitSha: gitSha(options.repositoryRoot),
        platform: platformKey(),
        versions: process.versions,
        results,
      },
      null,
      2,
    ),
  );
  rmSync(pending, { force: true });
  if (process.env.PERF_UPDATE_BASELINE === '1') {
    // Only the metrics of this run change: a run of one scenario (-g) leaves the others as they were.
    baselines[platformKey()] = { ...platformBaseline, ...Object.fromEntries(results.map((result) => [result.name, Number(result.median.toFixed(2))])) };
    writeAtomically(options.baselinePath, `${JSON.stringify(baselines, null, 2)}\n`);
    console.info(`baseline updated: ${options.baselinePath}`);
  }
  printTable(options.suite, runId, results);
  console.info(`results: ${resultsPath}`);
  return {
    runId,
    resultsPath,
    results,
    regressions: results.filter((result) => result.regression),
    overBudget: results.filter((result) => result.overBudget),
  };
}

/** Fails the caller when a run regressed or broke a budget. */
export function assertHealthy(summary: PerfSummary): void {
  const problems = [
    ...summary.regressions.map((result) => `${result.name}: regression (${result.median.toFixed(1)} vs baseline ${result.baseline})`),
    ...summary.overBudget.map((result) => `${result.name}: over budget (${result.median.toFixed(1)} > ${result.budget})`),
  ];
  if (problems.length > 0) throw new Error(`perf ${summary.runId}:\n${problems.join('\n')}`);
}

/** Times `body` `repetitions` times after `warmups` unmeasured calls. */
export async function sampleMs(body: () => unknown, repetitions: number, warmups = 2): Promise<number[]> {
  for (let index = 0; index < warmups; index += 1) await body();
  const samples: number[] = [];
  for (let index = 0; index < repetitions; index += 1) {
    const started = performance.now();
    await body();
    samples.push(performance.now() - started);
  }
  return samples;
}
