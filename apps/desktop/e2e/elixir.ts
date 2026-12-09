import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ElectronApplication, Page } from '@playwright/test';

/** Whether this machine has Elixir: tests of Elixir tabs need it, and are skipped without (BEAM integration). */
export function elixirInstalled(): boolean {
  try {
    execFileSync(process.platform === 'win32' ? 'elixir.bat' : 'elixir', ['--version'], { stdio: 'ignore', shell: process.platform === 'win32' });
    return true;
  } catch {
    return false;
  }
}

/** The first Elixir run of a test run may wait for the runner's build (seconds, once per test run). */
export const BUILD_TIMEOUT_MS = 90_000;

export interface SeededProfile {
  /** The temporary folder holding both; the test removes it. */
  root: string;
  profile: string;
  project: string;
}

export interface SeedOptions {
  environment?: string;
  logpoints?: number[];
  settings?: Record<string, unknown>;
  /** Drafts restored after the first one, which is the active tab. */
  moreDrafts?: Array<{ id: string; code: string; environment?: string }>;
}

/** A profile with one draft, and the settings if given. */
export function seedProfile(code: string, { environment, logpoints, settings, moreDrafts = [] }: SeedOptions = {}): SeededProfile {
  const root = mkdtempSync(path.join(os.tmpdir(), 'iskorka-e2e-elixir-'));
  const profile = path.join(root, 'profile');
  const project = path.join(root, 'project');
  mkdirSync(profile);
  mkdirSync(project);
  const draft = { id: 'draft', code, ...(environment ? { environment } : {}), ...(logpoints ? { logpoints } : {}) };
  writeFileSync(path.join(profile, 'drafts.json'), JSON.stringify({ open: [draft, ...moreDrafts], activeId: 'draft', closed: [] }));
  if (settings) writeFileSync(path.join(profile, 'settings.json'), JSON.stringify({ version: 2, ...settings }));
  return { root, profile, project };
}

export const outputLine = (window: Page, line: number) => window.locator(`[data-testid="output-line"][data-line="${line}"]`);

/** Engine hosts of Elixir tabs: one per tab whose VM has started. */
export const beamHostCount = (app: ElectronApplication): Promise<number> =>
  app.evaluate(({ app: electronApp }) => electronApp.getAppMetrics().filter((metric) => metric.name === 'iskorka-engine-beam').length);
