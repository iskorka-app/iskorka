import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import { checkDev, checkProd, pnpmFailure } from './check-licenses.mjs';

const scriptsDir = path.dirname(fileURLToPath(import.meta.url));
const scriptPath = path.join(scriptsDir, 'check-licenses.mjs');
const fixture = (name) => path.join(scriptsDir, 'fixtures', name);
const policy = JSON.parse(fs.readFileSync(path.join(scriptsDir, 'license-policy.json'), 'utf8'));

const pkg = (name, license) => ({ name, versions: ['1.0.0'], license });

function runCli(prodInput, devInput) {
  return spawnSync(process.execPath, [scriptPath, '--prod-input', prodInput, '--dev-input', devInput], { encoding: 'utf8' });
}

describe('production profile', () => {
  it('should accept allowlisted licenses', () => {
    assert.deepEqual(checkProd([pkg('a', 'MIT'), pkg('b', 'Apache-2.0'), pkg('c', 'BlueOak-1.0.0')], policy), []);
  });

  it('should reject a GPL dependency', () => {
    const violations = checkProd([pkg('fake-gpl', 'GPL-3.0-only')], policy);
    assert.equal(violations.length, 1);
    assert.equal(violations[0].name, 'fake-gpl');
  });

  it('should accept a dual license when one alternative is allowlisted', () => {
    assert.deepEqual(checkProd([pkg('dual', '(MIT OR GPL-3.0-only)')], policy), []);
  });

  it('should reject a conjunction that includes a non-allowlisted license', () => {
    assert.equal(checkProd([pkg('both', 'MIT AND GPL-3.0-only')], policy).length, 1);
  });

  it('should judge a WITH expression by its base license', () => {
    assert.deepEqual(checkProd([pkg('llvm', 'Apache-2.0 WITH LLVM-exception')], policy), []);
  });

  it('should reject a license that is not an SPDX expression', () => {
    const violations = checkProd([pkg('custom', 'SEE LICENSE IN LICENSE.md')], policy);
    assert.equal(violations.length, 1);
    assert.match(violations[0].reason, /unparseable/);
  });

  it('should accept a package exception only for the exact recorded license', () => {
    const withException = {
      ...policy,
      prod: { ...policy.prod, exceptions: { 'some-font': { license: 'OFL-1.1', reason: 'bundled font' } } },
    };
    assert.deepEqual(checkProd([pkg('some-font', 'OFL-1.1')], withException), []);
    assert.equal(checkProd([pkg('some-font', 'GPL-3.0-only')], withException).length, 1);
  });
});

describe('dev profile', () => {
  it('should allow weak copyleft and permissive licenses', () => {
    const result = checkDev([pkg('lightningcss', 'MPL-2.0'), pkg('ncsa', 'NCSA'), pkg('gpl-tool', 'GPL-3.0-only')], policy);
    assert.deepEqual(result.violations, []);
  });

  it('should reject AGPL and non-commercial licenses', () => {
    const result = checkDev([pkg('agpl', 'AGPL-3.0-only'), pkg('nc', 'CC-BY-NC-4.0'), pkg('polyform', 'PolyForm-Noncommercial-1.0.0')], policy);
    assert.deepEqual(result.violations.map((violation) => violation.name), ['agpl', 'nc', 'polyform']);
  });

  it('should warn instead of failing on an unparseable dev license', () => {
    const result = checkDev([pkg('odd', 'SEE LICENSE IN LICENSE')], policy);
    assert.deepEqual(result.violations, []);
    assert.equal(result.warnings.length, 1);
  });
});

describe('command line', () => {
  it('should exit 0 when there are no dependencies', () => {
    assert.equal(runCli(fixture('licenses-empty.txt'), fixture('licenses-empty.txt')).status, 0);
  });

  it('should exit 0 for compliant dependencies', () => {
    assert.equal(runCli(fixture('licenses-compliant.json'), fixture('licenses-empty.txt')).status, 0);
  });

  it('should exit 1 and name the package when a GPL dependency is added to production', () => {
    const result = runCli(fixture('licenses-gpl.json'), fixture('licenses-empty.txt'));
    assert.equal(result.status, 1);
    assert.match(result.stderr, /"name":"fake-gpl"/);
  });
});

describe('pnpmFailure', () => {
  const failed = (stdout) => Object.assign(new Error('Command failed: pnpm licenses list'), { stdout });

  it('should say how to restore packages missing from the pnpm store', () => {
    const report = { error: { code: 'ERR_PNPM_MISSING_PACKAGE_INDEX_FILE', message: "Failed to find package index file for a@1.0.0, please consider running 'pnpm install'" } };
    const { message } = pnpmFailure(failed(JSON.stringify(report)));
    assert.match(message, /Failed to find package index file for a@1\.0\.0/);
    assert.match(message, /^ {2}pnpm install --frozen-lockfile --force$/m);
  });

  it("should give pnpm's own reason for any other failure", () => {
    const { message } = pnpmFailure(failed(JSON.stringify({ error: { code: 'ERR_PNPM_OTHER', message: 'no lockfile' } })));
    assert.match(message, /no lockfile/);
    assert.doesNotMatch(message, /--force/);
  });

  it('should keep the original error when pnpm gave no reason', () => {
    for (const error of [failed('not json'), failed(''), failed('null'), new Error('spawn pnpm ENOENT')]) assert.equal(pnpmFailure(error), error);
  });
});
