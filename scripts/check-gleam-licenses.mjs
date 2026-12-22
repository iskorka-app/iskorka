#!/usr/bin/env node

/**
 * Script: Check the licenses of the Rust crates inside the gleam the app ships.
 *
 * Created: 2026-12-22
 * Status: active
 * Owner/author: Claude (agent) for Iskorka
 *
 * Purpose:
 *   Fail the release when a crate compiled into the native `gleam` or into
 *   compiler-wasm has a license outside the policy. The crates and their
 *   licenses come from the CycloneDX SBOM the Gleam release publishes beside
 *   each archive the app takes.
 *
 * Context:
 *   The app ships the official `gleam` executable (Resources/gleam-bin/) and
 *   compiler-wasm (Resources/gleam/), built from a few hundred Rust crates.
 *   ScanCode reads license texts in files, and a compiled binary carries
 *   none, so the release scan cannot see these crates.
 *
 * Why this exists:
 *   A new Gleam version can bring a crate under a license the app may not
 *   ship (GPL, for one). Reading the crates by hand on every version bump
 *   would miss it sooner or later.
 *
 * When to use:
 *   In CI on every push and in the release workflow: `pnpm check:gleam-licenses`.
 *   By hand after scripts/vendor-gleam.mjs pins a new Gleam version.
 *
 * When not to use:
 *   Not for the Hex packages people install in Gleam tabs: the app does not
 *   ship those.
 *
 * Inputs:
 *   - packages/engine-gleam/vendor/manifest.json: the compiler archive
 *     (`downloads.compiler`) and the native archives (`nativeGleam`)
 *   - <archive URL>.sbom.cyclonedx.json for each of them, from GitHub
 *     (or local files via --sbom-input, for tests)
 *   - scripts/license-policy.json: `prod.allow` and `crates.exceptions`
 *
 * Outputs:
 *   - JSON log lines on stdout/stderr and a final summary
 *   - Exit code 0 when every crate is allowed, 1 on violations, 2 on
 *     usage/runtime errors (a download that keeps failing, for one)
 *
 * Side effects:
 *   Downloads six SBOMs of ~370 KB each; writes nothing.
 *
 * Safety:
 *   Read-only. No secrets involved; the downloads are public.
 *
 * Idempotency:
 *   Safe to rerun any number of times.
 *
 * Resume:
 *   Not applicable: a run takes a few seconds.
 *
 * Environment:
 *   Network access to github.com unless every SBOM is given with --sbom-input.
 *
 * Usage:
 *   pnpm check:gleam-licenses
 *   node scripts/check-gleam-licenses.mjs --sbom-input scripts/fixtures/gleam-sbom-gpl.cdx.json
 *
 * Related:
 *   - scripts/license-policy.json (`crates`)
 *   - scripts/check-licenses.mjs (the same allowlist for npm packages)
 *   - scripts/check-gleam-licenses.test.mjs
 *   - docs/third-party/gleam.md
 *
 * Removal/deprecation:
 *   Keep while the app ships gleam's Rust code.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { checkAllowlist, evaluateLicense } from './check-licenses.mjs';

const SCRIPT_NAME = 'check-gleam-licenses.mjs';
const SCRIPTS_DIRECTORY = path.dirname(fileURLToPath(import.meta.url));
const POLICY = path.join(SCRIPTS_DIRECTORY, 'license-policy.json');
const MANIFEST = path.join(SCRIPTS_DIRECTORY, '..', 'packages', 'engine-gleam', 'vendor', 'manifest.json');
const SBOM_SUFFIX = '.sbom.cyclonedx.json';

const DOWNLOAD_TIMEOUT_MS = 60_000;
const DOWNLOAD_ATTEMPTS = 3;
const RETRY_BASE_MS = 1000;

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
  if (level === 'error' || level === 'warn') console.error(line);
  else console.log(line);
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function parseArgs(argv) {
  const options = { sbomInputs: [] };
  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index];
    if (flag === '--sbom-input') options.sbomInputs.push(argv[index + 1]);
    else throw new Error(`unknown argument: ${flag}`);
    index += 1;
  }
  return options;
}

/** The SBOM of every gleam archive the app takes: the compiler's, then each platform's executable. */
export function sbomUrls(manifest) {
  return [manifest.downloads.compiler, ...Object.values(manifest.nativeGleam)].map(({ url }) => `${url}${SBOM_SUFFIX}`);
}

/** The crates of a CycloneDX SBOM, gleam's own workspace crates last, each with its license expression. */
export function readCrates(sbom) {
  const components = [...(sbom.components ?? []), ...(sbom.metadata?.component?.components ?? [])];
  return components.map((component) => ({
    name: component.name,
    version: component.version,
    license: (component.licenses ?? [])
      .map((entry) => entry.expression ?? entry.license?.id ?? entry.license?.name)
      .filter(Boolean)
      .join(' AND '),
  }));
}

/** gleam's own crates: the workspace the SBOM describes, under gleam's licence. */
const workspaceNames = (sbom) => new Set((sbom.metadata?.component?.components ?? []).map((component) => component.name));

/**
 * The crates of the SBOMs that gleam-licences.html does not list, gleam's own
 * left out, sorted. The page lists the crates of gleam's Linux build only;
 * the rest are those of the other builds and of building. Throws when a
 * crate's license has no text on the page, which then cannot stand for it.
 */
export function cratesMissingFromPage(sboms, page) {
  const listed = new Set([...page.matchAll(/crates\.io\/crates\/([^/"]+)\/([^"]+)"/g)].map(([, name, version]) => `${name}@${version}`));
  const texts = new Set([...page.matchAll(/<h3 id="([^"]+)">/g)].map(([, id]) => id));
  const missing = new Map();
  for (const sbom of sboms) {
    const workspace = workspaceNames(sbom);
    for (const crate of readCrates(sbom)) {
      const key = `${crate.name}@${crate.version}`;
      if (!workspace.has(crate.name) && !listed.has(key)) missing.set(key, crate);
    }
  }
  const crates = [...missing.values()].sort((a, b) => `${a.name}@${a.version}`.localeCompare(`${b.name}@${b.version}`));
  for (const crate of crates) {
    // "MPL-2.0+" is MPL-2.0 or later: the MPL-2.0 text stands for it.
    if (!evaluateLicense(crate.license, (id) => texts.has(id.replace(/\+$/, ''))).ok) {
      throw new Error(`gleam-licences.html has no text of the license of ${crate.name}@${crate.version}: ${crate.license}`);
    }
  }
  return crates;
}

export function checkCrates(crates, policy) {
  const unlicensed = crates.filter((crate) => crate.license === '').map((crate) => ({ ...crate, reason: 'the SBOM gives no license' }));
  const licensed = crates.filter((crate) => crate.license !== '');
  return [...unlicensed, ...checkAllowlist(licensed, policy.prod.allow, policy.crates.exceptions)];
}

async function downloadJson(url) {
  for (let attempt = 1; attempt <= DOWNLOAD_ATTEMPTS; attempt += 1) {
    const started = performance.now();
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS) });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const json = await response.json();
      log('info', 'download_completed', { url, duration_ms: Math.round(performance.now() - started), attempt });
      return json;
    } catch (error) {
      const last = attempt === DOWNLOAD_ATTEMPTS;
      log(last ? 'error' : 'warn', last ? 'download_failed' : 'download_retry', { url, attempt, reason: error.message });
      if (last) throw error;
      await sleep(RETRY_BASE_MS * 2 ** (attempt - 1) + Math.random() * RETRY_BASE_MS);
    }
  }
  throw new Error(`unreachable: ${url}`);
}

async function main() {
  const startedAt = new Date();
  const options = parseArgs(process.argv.slice(2));
  const policy = JSON.parse(fs.readFileSync(POLICY, 'utf8'));
  const sources = options.sbomInputs.length > 0 ? options.sbomInputs : sbomUrls(JSON.parse(fs.readFileSync(MANIFEST, 'utf8')));
  log('info', 'script_started', { cwd: process.cwd(), policy: POLICY, sboms: sources });

  // One crate at one version may sit in several SBOMs; it is checked once.
  const crates = new Map();
  for (const source of sources) {
    const sbom = options.sbomInputs.length > 0 ? JSON.parse(fs.readFileSync(source, 'utf8')) : await downloadJson(source);
    for (const crate of readCrates(sbom)) crates.set(`${crate.name}@${crate.version}`, crate);
  }

  const violations = checkCrates([...crates.values()], policy);
  for (const violation of violations) log('error', 'license_violation', violation);

  const finishedAt = new Date();
  log(violations.length === 0 ? 'info' : 'error', 'script_finished', {
    status: violations.length === 0 ? 'completed' : 'failed',
    started_at: startedAt.toISOString(),
    finished_at: finishedAt.toISOString(),
    duration_ms: finishedAt - startedAt,
    sboms: sources.length,
    crates_checked: crates.size,
    violations: violations.length,
  });
  return violations.length === 0 ? EXIT_OK : EXIT_VIOLATIONS;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    process.exitCode = await main();
  } catch (error) {
    log('error', 'script_failed', { message: error.message });
    process.exitCode = EXIT_ERROR;
  }
}
