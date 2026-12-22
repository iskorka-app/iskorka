import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import { checkCrates, cratesMissingFromPage, readCrates, sbomUrls } from './check-gleam-licenses.mjs';

const scriptsDir = path.dirname(fileURLToPath(import.meta.url));
const scriptPath = path.join(scriptsDir, 'check-gleam-licenses.mjs');
const fixture = (name) => path.join(scriptsDir, 'fixtures', name);
const policy = JSON.parse(fs.readFileSync(path.join(scriptsDir, 'license-policy.json'), 'utf8'));
const manifest = JSON.parse(fs.readFileSync(path.join(scriptsDir, '..', 'packages', 'engine-gleam', 'vendor', 'manifest.json'), 'utf8'));

const crate = (name, license) => ({ name, version: '1.0.0', license });

function runCli(...inputs) {
  return spawnSync(process.execPath, [scriptPath, ...inputs.flatMap((input) => ['--sbom-input', input])], { encoding: 'utf8' });
}

describe('SBOMs', () => {
  it('should read the SBOM of the compiler and of every native gleam the app ships', () => {
    const urls = sbomUrls(manifest);
    assert.deepEqual(urls, [
      `${manifest.downloads.compiler.url}.sbom.cyclonedx.json`,
      ...Object.values(manifest.nativeGleam).map(({ url }) => `${url}.sbom.cyclonedx.json`),
    ]);
  });

  it("should list the crates and gleam's own crates with their license expressions", () => {
    const crates = readCrates(JSON.parse(fs.readFileSync(fixture('gleam-sbom-compliant.cdx.json'), 'utf8')));
    assert.deepEqual(
      crates.map(({ name, license }) => `${name} ${license}`),
      ['serde MIT OR Apache-2.0', 'im MPL-2.0+', 'priority-queue LGPL-3.0-or-later OR MPL-2.0', 'gleam-cli Apache-2.0'],
    );
  });
});

describe("crates gleam's licences page leaves out", () => {
  const sbom = JSON.parse(fs.readFileSync(fixture('gleam-sbom-compliant.cdx.json'), 'utf8'));
  const page = fs.readFileSync(fixture('gleam-licences-page.html'), 'utf8');

  it("should list the SBOM's crates the page does not, without gleam's own crates", () => {
    assert.deepEqual(
      cratesMissingFromPage([sbom], page).map(({ name, version, license }) => `${name}@${version} ${license}`),
      ['im@15.1.0 MPL-2.0+', 'priority-queue@2.3.1 LGPL-3.0-or-later OR MPL-2.0'],
    );
  });

  it('should fail on a crate whose license text the page does not carry', () => {
    const zlib = { ...sbom, components: [{ name: 'miniz', version: '0.1.0', licenses: [{ expression: 'Zlib' }] }] };
    assert.throws(() => cratesMissingFromPage([zlib], page), /miniz@0\.1\.0.*Zlib/);
  });
});

describe('crate licenses', () => {
  it('should accept allowlisted licenses and a choice that includes one', () => {
    assert.deepEqual(checkCrates([crate('a', 'MIT'), crate('b', 'MIT OR Apache-2.0 OR LGPL-2.1-or-later'), crate('c', 'Unicode-3.0')], policy), []);
  });

  it('should reject a GPL crate', () => {
    assert.deepEqual(checkCrates([crate('fake-gpl', 'GPL-3.0-only')], policy).map(({ name }) => name), ['fake-gpl']);
  });

  it('should accept a reviewed crate only under the license recorded for it', () => {
    assert.deepEqual(checkCrates([crate('pubgrub', 'MPL-2.0')], policy), []);
    assert.equal(checkCrates([crate('pubgrub', 'GPL-3.0-only')], policy).length, 1);
    assert.equal(checkCrates([crate('another-mpl-crate', 'MPL-2.0')], policy).length, 1);
  });

  it('should reject a crate without a license', () => {
    const violations = checkCrates([crate('silent', '')], policy);
    assert.equal(violations.length, 1);
    assert.match(violations[0].reason, /no license/);
  });
});

describe('command line', () => {
  it('should exit 0 when every crate is allowed', () => {
    assert.equal(runCli(fixture('gleam-sbom-compliant.cdx.json')).status, 0);
  });

  it('should exit 1 and name the crate when one is GPL', () => {
    const result = runCli(fixture('gleam-sbom-compliant.cdx.json'), fixture('gleam-sbom-gpl.cdx.json'));
    assert.equal(result.status, 1);
    assert.match(result.stderr, /"name":"fake-gpl"/);
  });
});
