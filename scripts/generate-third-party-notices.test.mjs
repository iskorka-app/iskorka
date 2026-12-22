import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import { LICENSE_FILES } from '../apps/desktop/src/shared/about.ts';
import { THEMES } from '../apps/desktop/src/shared/themes.ts';
import { httpsUrl, thirdPartyNotices } from './generate-third-party-notices.mjs';

const scriptsDir = path.dirname(fileURLToPath(import.meta.url));
const scriptPath = path.join(scriptsDir, 'generate-third-party-notices.mjs');
const repoRoot = path.resolve(scriptsDir, '..');
const gleamVendor = path.join(repoRoot, 'packages', 'engine-gleam', 'vendor');

const roots = [];
after(() => {
  for (const root of roots) fs.rmSync(root, { recursive: true, force: true });
});

function temporaryFolder() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'iskorka-notices-'));
  roots.push(root);
  return root;
}

/** An installed package: its package.json and the files given. */
function installPackage(root, folder, manifest, files = {}) {
  const directory = path.join(root, folder);
  fs.mkdirSync(directory, { recursive: true });
  fs.writeFileSync(path.join(directory, 'package.json'), JSON.stringify(manifest));
  for (const [name, text] of Object.entries(files)) fs.writeFileSync(path.join(directory, name), text);
  return directory;
}

/** pnpm's report entry for installed folders, as readLicensesReport gives it. */
const dependency = (name, license, ...paths) => ({ name, versions: paths.map(() => 'x'), paths, license });

function fixtureElectron(root) {
  return installPackage(root, 'electron', { name: 'electron', version: '45.0.0', license: 'MIT', repository: 'https://github.com/electron/electron' }, { LICENSE: 'Copyright (c) Electron contributors' });
}

const noticesOf = (notices, title) => notices.groups.find((group) => group.title === title)?.notices ?? [];

describe('npm packages', () => {
  it('should list a dependency with its license files, its notices and an https homepage', () => {
    const root = temporaryFolder();
    const alpha = installPackage(
      root,
      'alpha',
      { name: 'alpha', version: '1.2.3', license: 'MIT', repository: { type: 'git', url: 'git+https://github.com/owner/alpha.git' } },
      {
        LICENSE: '﻿MIT License\r\n\r\nCopyright (c) Alpha\r\n\r\n',
        NOTICE: 'Alpha includes Beta.',
        'ThirdPartyNotices.txt': 'Gamma: MIT',
        'license.js': 'module.exports = "MIT";',
        'README.md': '# alpha',
      },
    );
    const notices = thirdPartyNotices({ dependencies: [dependency('alpha', '(MIT OR Apache-2.0)', alpha)], electron: fixtureElectron(root) });
    assert.deepEqual(noticesOf(notices, 'npm packages'), [
      {
        name: 'alpha',
        version: '1.2.3',
        // pnpm's reading of the license, which check-licenses.mjs judged, not package.json's.
        license: '(MIT OR Apache-2.0)',
        homepage: 'https://github.com/owner/alpha',
        note: null,
        texts: [
          { file: 'LICENSE', text: 'MIT License\n\nCopyright (c) Alpha' },
          { file: 'NOTICE', text: 'Alpha includes Beta.' },
          { file: 'ThirdPartyNotices.txt', text: 'Gamma: MIT' },
        ],
        file: null,
      },
    ]);
  });

  it('should leave the standard text to the license when a package has no license file', () => {
    const root = temporaryFolder();
    const bare = installPackage(root, 'bare', { name: 'bare', version: '1.0.0', license: 'ISC', homepage: 'http://example.com' });
    const [notice] = noticesOf(thirdPartyNotices({ dependencies: [dependency('bare', 'ISC', bare)], electron: fixtureElectron(root) }), 'npm packages');
    assert.equal(notice?.license, 'ISC');
    assert.deepEqual(notice?.texts, []);
    // Only https links open from the app.
    assert.equal(notice?.homepage, null);
  });

  it('should list each installed version once, sorted by name and version', () => {
    const root = temporaryFolder();
    const newer = installPackage(root, 'mini-2', { name: 'mini', version: '2.0.0', license: 'ISC' }, { LICENSE: 'ISC' });
    const older = installPackage(root, 'mini-1', { name: 'mini', version: '1.0.0', license: 'ISC' }, { LICENSE: 'ISC' });
    const zed = installPackage(root, 'zed', { name: 'Zed', version: '1.0.0', license: 'MIT' }, { LICENSE: 'MIT' });
    const notices = thirdPartyNotices({
      dependencies: [dependency('Zed', 'MIT', zed), dependency('mini', 'ISC', newer, older), dependency('mini', 'ISC', older)],
      electron: fixtureElectron(root),
    });
    assert.deepEqual(
      noticesOf(notices, 'npm packages').map((notice) => `${notice.name}@${notice.version}`),
      ['mini@1.0.0', 'mini@2.0.0', 'Zed@1.0.0'],
    );
  });

  it('should list packages bundled from outside the dependencies with the license of their package.json', () => {
    const root = temporaryFolder();
    const typings = installPackage(root, 'types-node', { name: '@types/node', version: '24.0.0', license: 'MIT', homepage: 'https://github.com/DefinitelyTyped/DefinitelyTyped' }, { LICENSE: 'MIT' });
    const [notice] = noticesOf(thirdPartyNotices({ dependencies: [], bundled: [typings], electron: fixtureElectron(root) }), 'npm packages');
    assert.equal(notice?.name, '@types/node');
    assert.equal(notice?.license, 'MIT');
    assert.deepEqual(notice?.texts, [{ file: 'LICENSE', text: 'MIT' }]);
  });

  it('should carry the attribution CC-BY asks for, from docs/third-party/npm.md', () => {
    const root = temporaryFolder();
    const exceptions = installPackage(root, 'spdx-exceptions', { name: 'spdx-exceptions', version: '2.5.0', license: 'CC-BY-3.0' });
    const [notice] = noticesOf(thirdPartyNotices({ dependencies: [dependency('spdx-exceptions', 'CC-BY-3.0', exceptions)], electron: fixtureElectron(root) }), 'npm packages');
    assert.match(notice?.note ?? '', /^SPDX License Exceptions list, Copyright © 2010-2015 Linux Foundation and its Contributors, CC BY 3.0 Unported\.$/);
  });
});

describe('what ships beside the npm packages', () => {
  it("should list Electron with its license and point to Chromium's file", () => {
    const notices = noticesOf(thirdPartyNotices({ dependencies: [], electron: fixtureElectron(temporaryFolder()) }), 'Electron and Chromium');
    assert.deepEqual(
      notices.map((notice) => [notice.name, notice.version, notice.texts.map((text) => text.file), notice.file]),
      [
        ['electron', '45.0.0', ['LICENSE'], null],
        ['Chromium', null, [], 'chromium'],
      ],
    );
  });

  it('should give every licence file of the Gleam vendor folder a notice with its version', () => {
    const manifest = JSON.parse(fs.readFileSync(path.join(gleamVendor, 'manifest.json'), 'utf8'));
    const notices = noticesOf(thirdPartyNotices({ dependencies: [], electron: fixtureElectron(temporaryFolder()) }), 'Gleam');
    const shipped = fs.readdirSync(path.join(gleamVendor, 'licences')).sort();
    const listed = notices.flatMap((notice) => [...(notice.file === 'gleam-crates' ? ['gleam-licences.html'] : []), ...notice.texts.map((text) => text.file)]).sort();
    assert.deepEqual(listed, shipped);
    assert.equal(notices.find((notice) => notice.name === 'gleam')?.version, manifest.gleam);
    assert.equal(notices.find((notice) => notice.name === 'gleam_stdlib')?.version, manifest.gleamStdlib);
    assert.equal(notices.find((notice) => notice.name === 'glexer')?.license, 'MIT');
    // MPL-2.0 lets the compiler ship as long as it says where the crates' sources are.
    assert.match(notices.find((notice) => notice.file === 'gleam-crates')?.note ?? '', /MPL-2\.0: im, sized-chunks, bitmaps, pubgrub, [^;]* — sources on crates\.io/);
    // gleam's own page lists the crates of its Linux build; those of the other builds come beside it.
    const crates = notices.find((notice) => notice.file === 'gleam-crates');
    assert.match(crates?.texts.map((text) => text.text).join('') ?? '', /schannel@0\.1\.29 +MIT\n[\s\S]*security-framework@3\.7\.0 +MIT OR Apache-2\.0\n/);
    // The native gleam ships under the compiler's licence.
    assert.match(notices.find((notice) => notice.name === 'gleam')?.note ?? '', /native gleam executable \(gleam-bin\/\)/);
  });

  it('should fail on a Gleam licence file the docs do not list', () => {
    const root = temporaryFolder();
    const vendor = path.join(root, 'vendor');
    fs.cpSync(path.join(gleamVendor, 'licences'), path.join(vendor, 'licences'), { recursive: true });
    fs.copyFileSync(path.join(gleamVendor, 'manifest.json'), path.join(vendor, 'manifest.json'));
    fs.writeFileSync(path.join(vendor, 'licences', 'mystery-LICENSE'), 'MIT');
    assert.throws(() => thirdPartyNotices({ dependencies: [], electron: fixtureElectron(root), gleamVendor: vendor }), /mystery-LICENSE .*gleam\.md/);
  });

  it('should credit the palette of every theme of the app', () => {
    const notices = noticesOf(thirdPartyNotices({ dependencies: [], electron: fixtureElectron(temporaryFolder()) }), 'Theme colours');
    const credited = notices.flatMap((notice) => notice.name.split(', ')).sort();
    assert.deepEqual(credited, THEMES.map((theme) => theme.name).sort());
    assert.ok(notices.every((notice) => notice.license === 'MIT' && notice.homepage?.startsWith('https://')));
  });

  it('should name only license files the app can open', () => {
    const notices = thirdPartyNotices({ dependencies: [], electron: fixtureElectron(temporaryFolder()) });
    const files = notices.groups.flatMap((group) => group.notices).flatMap((notice) => (notice.file === null ? [] : [notice.file]));
    assert.deepEqual([...new Set(files)].sort(), [...LICENSE_FILES].sort());
  });
});

describe('homepages', () => {
  it('should turn npm spellings of a repository into https URLs', () => {
    assert.equal(httpsUrl('git+https://github.com/owner/repo.git'), 'https://github.com/owner/repo');
    assert.equal(httpsUrl('git://github.com/owner/repo.git'), 'https://github.com/owner/repo');
    assert.equal(httpsUrl('git+ssh://git@github.com/owner/repo.git'), 'https://github.com/owner/repo');
    assert.equal(httpsUrl('git@github.com:owner/repo.git'), 'https://github.com/owner/repo');
    assert.equal(httpsUrl('github:owner/repo'), 'https://github.com/owner/repo');
    assert.equal(httpsUrl('owner/repo'), 'https://github.com/owner/repo');
    assert.equal(httpsUrl('https://example.com/docs#readme'), 'https://example.com/docs#readme');
  });

  it('should drop what the app would not open', () => {
    assert.equal(httpsUrl('http://example.com'), null);
    assert.equal(httpsUrl('javascript:alert(1)'), null);
    assert.equal(httpsUrl(undefined), null);
  });
});

describe('command line', () => {
  it("should write the notices of the app's real dependencies, the same on every run", () => {
    const root = temporaryFolder();
    const run = (out) => spawnSync(process.execPath, [scriptPath, '--out', out], { encoding: 'utf8' });
    const first = run(path.join(root, 'first.json'));
    assert.equal(first.status, 0, first.stderr);
    const second = run(path.join(root, 'second.json'));
    assert.equal(second.status, 0, second.stderr);
    const text = fs.readFileSync(path.join(root, 'first.json'), 'utf8');
    assert.equal(fs.readFileSync(path.join(root, 'second.json'), 'utf8'), text);

    const notices = JSON.parse(text).groups.flatMap((group) => group.notices);
    // Bundled into the renderer, so not in the packed node_modules: their licenses travel only here.
    for (const name of ['react', 'monaco-editor']) {
      const notice = notices.find((candidate) => candidate.name === name);
      assert.match(notice?.texts[0]?.text ?? '', /Copyright/, name);
    }
    // A dependency of a workspace package the app bundles, not of the app itself.
    assert.ok(notices.some((notice) => notice.name === 'magic-string'));
    assert.ok(!text.includes(repoRoot), 'local paths stay out of the file');
  });

  it('should fail without an output file', () => {
    const result = spawnSync(process.execPath, [scriptPath], { encoding: 'utf8' });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /--out is required/);
  });
});
