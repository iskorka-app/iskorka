#!/usr/bin/env node

/**
 * Script: Check a ScanCode scan of the packaged app against the license policy.
 *
 * Created: 2026-12-09
 * Status: active
 * Owner/author: Claude (agent) for Iskorka
 *
 * Purpose:
 *   Fail the release build when ScanCode finds, in the files the app ships,
 *   a license the project cannot ship under MIT: GPL, LGPL, AGPL, SSPL,
 *   BUSL, non-commercial or proprietary terms. A license offered as one of
 *   several (MIT OR GPL-2.0) passes when one of its choices is not denied.
 *
 * Context:
 *   scripts/check-licenses.mjs trusts each package's declared license.
 *   ScanCode reads the files themselves, so it also catches vendored code,
 *   copied snippets and bundles whose metadata says less than their text.
 *
 * When to use:
 *   In the release workflow, on the unpacked app: the extracted app.asar,
 *   app.asar.unpacked and the app's own resources (not Electron's binaries,
 *   whose licenses ship as LICENSE.electron.txt and LICENSES.chromium.html).
 *
 * When not to use:
 *   On the source tree: dev dependencies and tests are not shipped and have
 *   their own, softer check.
 *
 * Inputs:
 *   - A ScanCode JSON report (scancode --license --json <file> ...), with
 *     detected_license_expression_spdx per file (ScanCode 32 and later).
 *   - scripts/license-policy.json, its "scan" section: denyPatterns (regular
 *     expressions over SPDX ids) and exceptions (a path pattern, the exact
 *     expression found there, and why it is fine).
 *
 * Outputs:
 *   JSON log lines, one per denied finding, and a final summary. Exit code 0
 *   when nothing is denied, 1 on findings, 2 on usage or runtime errors.
 *
 * Side effects:
 *   None: reads two files.
 *
 * Idempotency / resume:
 *   Safe to rerun; a run takes a moment.
 *
 * Usage:
 *   node scripts/check-scancode.mjs scancode.json
 *   node scripts/check-scancode.mjs scancode.json --policy scripts/license-policy.json
 *
 * Related:
 *   - scripts/check-licenses.mjs (the expression evaluator), scripts/license-policy.json
 *   - .github/workflows/release.yml (runs ScanCode and this check)
 *   - scripts/check-scancode.test.mjs
 *
 * Removal/deprecation:
 *   Keep while releases are built; replace only with an equivalent gate.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { evaluateLicense } from './check-licenses.mjs';

const SCRIPT_NAME = 'check-scancode.mjs';
const DEFAULT_POLICY_PATH = path.join(path.dirname(fileURLToPath(import.meta.url)), 'license-policy.json');

const EXIT_OK = 0;
const EXIT_FINDINGS = 1;
const EXIT_ERROR = 2;

const runId = `${new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, '').replace('T', '-')}-${crypto.randomBytes(3).toString('hex')}`;

function log(level, event, data = {}) {
  const line = JSON.stringify({ ts: new Date().toISOString(), level, event, script: SCRIPT_NAME, run_id: runId, ...data });
  if (level === 'error' || level === 'warn') console.error(line);
  else console.log(line);
}

/**
 * The files of a ScanCode report whose licenses the policy denies, minus the
 * reviewed exceptions. An expression that cannot be parsed counts as denied:
 * a human has to look at it.
 */
export function deniedFindings(report, policy) {
  const denyPatterns = policy.scan.denyPatterns.map((pattern) => new RegExp(pattern, 'i'));
  const exceptions = (policy.scan.exceptions ?? []).map((exception) => ({ ...exception, pathPattern: new RegExp(exception.path) }));
  const findings = [];
  for (const file of report.files ?? []) {
    const expression = file.detected_license_expression_spdx;
    if (file.type !== 'file' || !expression) continue;
    const verdict = evaluateLicense(expression, (id) => !denyPatterns.some((pattern) => pattern.test(id)));
    if (verdict.ok) continue;
    if (exceptions.some((exception) => exception.pathPattern.test(file.path) && exception.expression === expression)) continue;
    findings.push({ path: file.path, expression, reason: verdict.reason ?? 'denied license' });
  }
  return findings;
}

function main() {
  const startedAt = new Date();
  const args = process.argv.slice(2);
  const reportPath = args[0];
  if (!reportPath || reportPath.startsWith('--')) throw new Error('usage: check-scancode.mjs <scancode.json> [--policy <path>]');
  const policyIndex = args.indexOf('--policy');
  const policyPath = policyIndex === -1 ? DEFAULT_POLICY_PATH : args[policyIndex + 1];
  log('info', 'script_started', { cwd: process.cwd(), report: reportPath, policy: policyPath });

  const report = JSON.parse(fs.readFileSync(reportPath, 'utf8'));
  const policy = JSON.parse(fs.readFileSync(policyPath, 'utf8'));
  const findings = deniedFindings(report, policy);
  for (const finding of findings) log('error', 'license_denied', finding);

  const finishedAt = new Date();
  log(findings.length === 0 ? 'info' : 'error', 'script_finished', {
    status: findings.length === 0 ? 'completed' : 'failed',
    started_at: startedAt.toISOString(),
    finished_at: finishedAt.toISOString(),
    duration_ms: finishedAt - startedAt,
    files_scanned: (report.files ?? []).filter((file) => file.type === 'file').length,
    findings: findings.length,
  });
  return findings.length === 0 ? EXIT_OK : EXIT_FINDINGS;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    process.exitCode = main();
  } catch (error) {
    log('error', 'script_failed', { message: error.message });
    process.exitCode = EXIT_ERROR;
  }
}
