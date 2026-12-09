import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import { deniedFindings } from './check-scancode.mjs';

const scriptsDir = path.dirname(fileURLToPath(import.meta.url));
const policy = JSON.parse(fs.readFileSync(path.join(scriptsDir, 'license-policy.json'), 'utf8'));

const report = (...files) => ({ files: files.map(([filePath, expression]) => ({ path: filePath, type: 'file', detected_license_expression_spdx: expression })) });

describe('scan of the packaged app', () => {
  it('should accept permissive licenses', () => {
    assert.deepEqual(deniedFindings(report(['app/node_modules/a/LICENSE', 'MIT'], ['app/node_modules/b/index.js', 'Apache-2.0 AND BSD-3-Clause']), policy), []);
  });

  it('should deny GPL, LGPL and AGPL code', () => {
    const findings = deniedFindings(report(['a.js', 'GPL-2.0-only'], ['b.js', 'LGPL-2.1-or-later'], ['c.js', 'AGPL-3.0-only'], ['d.js', 'MIT']), policy);
    assert.deepEqual(findings.map((finding) => finding.path), ['a.js', 'b.js', 'c.js']);
  });

  it('should accept a choice of licenses when one choice is allowed', () => {
    assert.deepEqual(deniedFindings(report(['a.js', 'MIT OR GPL-2.0-only'], ['b.js', '(MIT AND ISC) OR GPL-3.0-only']), policy), []);
  });

  it('should deny GPL with an exception, which is still GPL', () => {
    assert.equal(deniedFindings(report(['a.js', 'GPL-2.0-only WITH Classpath-exception-2.0']), policy).length, 1);
  });

  it('should skip files without a license and folders', () => {
    const scan = { files: [{ path: 'a.js', type: 'file', detected_license_expression_spdx: null }, { path: 'dir', type: 'directory', detected_license_expression_spdx: 'GPL-2.0-only' }] };
    assert.deepEqual(deniedFindings(scan, policy), []);
  });

  it('should let a reviewed exception through only for its path and expression', () => {
    const reviewed = { ...policy, scan: { ...policy.scan, exceptions: [{ path: '^app/node_modules/x/', expression: 'GPL-2.0-only', reason: 'test' }] } };
    assert.deepEqual(deniedFindings(report(['app/node_modules/x/README.md', 'GPL-2.0-only']), reviewed), []);
    assert.equal(deniedFindings(report(['app/node_modules/x/README.md', 'GPL-3.0-only']), reviewed).length, 1);
    assert.equal(deniedFindings(report(['app/node_modules/y/README.md', 'GPL-2.0-only']), reviewed).length, 1);
  });
});
