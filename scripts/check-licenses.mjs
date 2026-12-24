#!/usr/bin/env node

/**
 * Script: Check dependency licenses against the project license policy.
 *
 * Created: 2026-11-23
 * Last updated: 2026-12-24 (says why pnpm failed and how to restore its store)
 * Status: active
 * Owner/author: Claude (agent) for Iskorka
 *
 * Purpose:
 *   Fail CI when a dependency's license would conflict with releasing
 *   Iskorka under MIT. Production dependencies must be on the strict allowlist
 *   (or carry a per-package exception); dev dependencies only must not be
 *   AGPL or non-commercial.
 *
 * Context:
 *   The project must stay releasable under MIT, so scripts/license-policy.json
 *   holds production dependencies to permissive licenses. pnpm has no
 *   reliable third-party license gate (license-checker and licensee lack pnpm
 *   support), so this script reads `pnpm licenses list --json` directly.
 *
 * Why this exists:
 *   Remembering the allowlist by hand does not scale; metadata like Remix
 *   Icon's license change slip through unless a machine checks every PR.
 *
 * When to use:
 *   On every push in CI and locally before adding a production dependency:
 *   `pnpm check:licenses`.
 *
 * When not to use:
 *   It is not a release-time audit: it trusts package.json metadata. Before a
 *   release, also run ScanCode over the unpacked build.
 *
 * Inputs:
 *   - Output of `pnpm licenses list --prod --json` and `--dev --json`
 *     (or fixture files via --prod-input / --dev-input)
 *   - scripts/license-policy.json (or --policy <path>)
 *
 * Outputs:
 *   - JSON log lines on stdout/stderr, one per event, plus a final summary
 *   - Exit code 0 when compliant, 1 on violations, 2 on usage/runtime errors
 *
 * Side effects:
 *   None. Read-only: spawns pnpm, reads files, writes nothing.
 *
 * Safety:
 *   Logs package names and license ids only; no secrets are involved.
 *
 * Idempotency:
 *   Safe to rerun any number of times.
 *
 * Resume:
 *   Not applicable: a run takes about a second.
 *
 * Environment:
 *   Requires pnpm on PATH when no --prod-input/--dev-input is given.
 *
 * Usage:
 *   pnpm check:licenses
 *   node scripts/check-licenses.mjs --prod-input scripts/fixtures/licenses-gpl.json --dev-input scripts/fixtures/licenses-empty.txt
 *
 * Related:
 *   - scripts/license-policy.json
 *   - scripts/check-licenses.test.mjs
 *   - scripts/README.md
 *   - docs/third-party/fonts.md, docs/third-party/npm.md (terms of the exceptions)
 *   - scripts/generate-third-party-notices.mjs (lists the same packages with their texts)
 *
 * Removal/deprecation:
 *   Keep for the life of the project. Replace only with an equivalent gate.
 */

import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT_NAME = 'check-licenses.mjs';
const DEFAULT_POLICY_PATH = path.join(path.dirname(fileURLToPath(import.meta.url)), 'license-policy.json');
const NO_PACKAGES_MARKER = 'No licenses in packages found';

const EXIT_OK = 0;
const EXIT_VIOLATIONS = 1;
const EXIT_ERROR = 2;

function createRunId(date = new Date()) {
  const stamp = date.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, '').replace('T', '-');
  return `${stamp}-${crypto.randomBytes(3).toString('hex')}`;
}

const runId = createRunId();

function log(level, event, data = {}) {
  const line = JSON.stringify({ ts: new Date().toISOString(), level, event, script: SCRIPT_NAME, run_id: runId, ...data });
  if (level === 'error' || level === 'warn') {
    console.error(line);
  } else {
    console.log(line);
  }
}

function parseArgs(argv) {
  const options = { policyPath: DEFAULT_POLICY_PATH, prodInput: null, devInput: null };
  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index];
    const value = argv[index + 1];
    if (flag === '--policy') options.policyPath = value;
    else if (flag === '--prod-input') options.prodInput = value;
    else if (flag === '--dev-input') options.devInput = value;
    else throw new Error(`unknown argument: ${flag}`);
    index += 1;
  }
  return options;
}

/** pnpm's code for a package that is installed here but gone from its store, e.g. after `pnpm store prune`. */
const MISSING_FROM_STORE = 'ERR_PNPM_MISSING_PACKAGE_INDEX_FILE';

/**
 * The error to report for a failed `pnpm --json`: pnpm writes its reason to
 * stdout, which the error of the child process does not show.
 */
export function pnpmFailure(error) {
  let reason;
  try {
    reason = JSON.parse(error.stdout)?.error;
  } catch {
    // Not a JSON answer: the child process's own error is all there is.
    return error;
  }
  if (!reason?.message) return error;
  const lines = [reason.message];
  // A plain `pnpm install` finds node_modules up to date and restores nothing.
  if (reason.code === MISSING_FROM_STORE) lines.push('The pnpm store has lost installed packages. To restore them:', '  pnpm install --frozen-lockfile --force');
  return new Error(lines.join('\n'), { cause: error });
}

function runPnpm(args) {
  try {
    // pnpm is pnpm.cmd on Windows, which Node starts only through a shell.
    return execFileSync('pnpm', args, { encoding: 'utf8', shell: process.platform === 'win32' });
  } catch (error) {
    throw pnpmFailure(error);
  }
}

/**
 * The packages of one scope (prod or dev) with their licenses, from pnpm or
 * from a saved report. `filter` narrows the workspace to the projects pnpm's
 * --filter selects, e.g. `@iskorka/desktop...` for the app and the workspace
 * packages it depends on. `paths` are the installed folders, one per version.
 */
export function readLicensesReport(scope, inputPath, { filter } = {}) {
  const args = [...(filter ? ['--filter', filter] : []), 'licenses', 'list', `--${scope}`, '--json'];
  const raw = inputPath
    ? fs.readFileSync(inputPath, 'utf8')
    : runPnpm(args);
  if (raw.trim().startsWith(NO_PACKAGES_MARKER)) return [];
  const byLicense = JSON.parse(raw);
  return Object.entries(byLicense).flatMap(([license, packages]) =>
    packages.map((pkg) => ({ name: pkg.name, versions: pkg.versions, paths: pkg.paths ?? [], license })),
  );
}

// SPDX expression grammar: or := and ("OR" and)*; and := with ("AND" with)*;
// with := atom ("WITH" id)?; atom := id | "(" or ")". Exceptions after WITH
// only narrow a license, so the base id decides acceptability.
function tokenize(expression) {
  return expression.replace(/[()]/g, ' $& ').trim().split(/\s+/).filter(Boolean);
}

function parseExpression(expression) {
  const tokens = tokenize(expression);
  let position = 0;
  const peek = () => tokens[position];
  const take = () => tokens[position++];

  function parseAtom() {
    const token = take();
    if (token === undefined) throw new Error('unexpected end of license expression');
    if (token === '(') {
      const node = parseOr();
      if (take() !== ')') throw new Error('missing closing parenthesis');
      return node;
    }
    if (['AND', 'OR', 'WITH', ')'].includes(token)) throw new Error(`unexpected token ${token}`);
    return { type: 'id', id: token };
  }
  function parseWith() {
    const node = parseAtom();
    if (peek() === 'WITH') {
      take();
      take();
    }
    return node;
  }
  function parseAnd() {
    const children = [parseWith()];
    while (peek() === 'AND') {
      take();
      children.push(parseWith());
    }
    return children.length === 1 ? children[0] : { type: 'and', children };
  }
  function parseOr() {
    const children = [parseAnd()];
    while (peek() === 'OR') {
      take();
      children.push(parseAnd());
    }
    return children.length === 1 ? children[0] : { type: 'or', children };
  }

  const tree = parseOr();
  if (position !== tokens.length) throw new Error(`trailing tokens in "${expression}"`);
  return tree;
}

function satisfies(tree, isAcceptable) {
  if (tree.type === 'id') return isAcceptable(tree.id);
  if (tree.type === 'and') return tree.children.every((child) => satisfies(child, isAcceptable));
  return tree.children.some((child) => satisfies(child, isAcceptable));
}

export function evaluateLicense(license, isAcceptable) {
  try {
    return { ok: satisfies(parseExpression(license), isAcceptable) };
  } catch (error) {
    return { ok: false, reason: `unparseable license expression: ${error.message}` };
  }
}

/**
 * The packages whose license is not on the allowlist `allow`, unless
 * `exceptions` names the package with exactly that license.
 */
export function checkAllowlist(packages, allow, exceptions) {
  const allowed = new Set(allow);
  const violations = [];
  for (const pkg of packages) {
    const exception = exceptions[pkg.name];
    if (exception && exception.license === pkg.license) continue;
    const verdict = evaluateLicense(pkg.license, (id) => allowed.has(id));
    if (!verdict.ok) {
      violations.push({ ...pkg, reason: verdict.reason ?? 'license is not on the production allowlist' });
    }
  }
  return violations;
}

export const checkProd = (packages, policy) => checkAllowlist(packages, policy.prod.allow, policy.prod.exceptions);

// Dev profile is soft: an unparseable license is a warning, not a failure.
export function checkDev(packages, policy) {
  const denyPatterns = policy.dev.denyPatterns.map((pattern) => new RegExp(pattern, 'i'));
  const violations = [];
  const warnings = [];
  for (const pkg of packages) {
    const verdict = evaluateLicense(pkg.license, (id) => !denyPatterns.some((pattern) => pattern.test(id)));
    if (verdict.ok) continue;
    if (verdict.reason === undefined) violations.push({ ...pkg, reason: 'license is denied for dev dependencies' });
    else warnings.push({ ...pkg, reason: verdict.reason });
  }
  return { violations, warnings };
}

function main() {
  const startedAt = new Date();
  const options = parseArgs(process.argv.slice(2));
  log('info', 'script_started', { cwd: process.cwd(), policy: options.policyPath, prod_input: options.prodInput, dev_input: options.devInput });

  const policy = JSON.parse(fs.readFileSync(options.policyPath, 'utf8'));
  const prodPackages = readLicensesReport('prod', options.prodInput);
  const devPackages = readLicensesReport('dev', options.devInput);
  log('info', 'packages_loaded', { prod: prodPackages.length, dev: devPackages.length });

  const prodViolations = checkProd(prodPackages, policy);
  const { violations: devViolations, warnings: devWarnings } = checkDev(devPackages, policy);
  for (const violation of prodViolations) log('error', 'license_violation', { scope: 'prod', ...violation });
  for (const violation of devViolations) log('error', 'license_violation', { scope: 'dev', ...violation });
  for (const warning of devWarnings) log('warn', 'license_unparseable', { scope: 'dev', ...warning });

  const violations = prodViolations.length + devViolations.length;
  const finishedAt = new Date();
  log(violations === 0 ? 'info' : 'error', 'script_finished', {
    status: violations === 0 ? 'completed' : 'failed',
    started_at: startedAt.toISOString(),
    finished_at: finishedAt.toISOString(),
    duration_ms: finishedAt - startedAt,
    prod_checked: prodPackages.length,
    dev_checked: devPackages.length,
    prod_violations: prodViolations.length,
    dev_violations: devViolations.length,
    dev_warnings: devWarnings.length,
  });
  return violations === 0 ? EXIT_OK : EXIT_VIOLATIONS;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    process.exitCode = main();
  } catch (error) {
    log('error', 'script_failed', { message: error.message });
    process.exitCode = EXIT_ERROR;
  }
}
