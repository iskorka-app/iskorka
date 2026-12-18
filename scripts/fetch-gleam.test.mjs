import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';

import { executableName, fetchGleam, tarCommand } from './fetch-gleam.mjs';

const work = fs.mkdtempSync(path.join(os.tmpdir(), 'iskorka-fetch-gleam-'));
const platform = process.platform;
const arch = process.arch;

/** A release archive as Gleam publishes it: the executable at the top. */
function makeArchive() {
  const content = path.join(work, 'content');
  fs.mkdirSync(content, { recursive: true });
  fs.writeFileSync(path.join(content, executableName(platform)), '#!/bin/sh\necho gleam 1.18.1\n');
  const archive = path.join(work, 'gleam.tar.gz');
  // The script's own tar: on Windows the one on PATH is Git's, which reads C: as a host to connect to.
  execFileSync(tarCommand(), ['-czf', archive, '-C', content, executableName(platform)]);
  return fs.readFileSync(archive);
}

const archive = makeArchive();
const archiveSha256 = crypto.createHash('sha256').update(archive).digest('hex');
let requests = 0;
let server;
let baseUrl;

function writeManifest(name, sha256) {
  const manifest = path.join(work, name);
  fs.writeFileSync(manifest, JSON.stringify({ gleam: '1.18.1', nativeGleam: { [`${platform}-${arch}`]: { url: `${baseUrl}/gleam.tar.gz`, sha256 } } }));
  return manifest;
}

before(async () => {
  server = http.createServer((_request, response) => {
    requests += 1;
    response.end(archive);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

after(() => {
  server.close();
  fs.rmSync(work, { recursive: true, force: true });
});

describe('fetching the native gleam', () => {
  it('should unpack the pinned archive into the platform folder, then not download it again', async () => {
    const directory = path.join(work, 'native');
    const manifest = writeManifest('manifest.json', archiveSha256);

    const executable = await fetchGleam({ manifest, directory });

    assert.equal(executable, path.join(directory, `${platform}-${arch}`, executableName(platform)));
    assert.match(fs.readFileSync(executable, 'utf8'), /gleam 1\.18\.1/);
    const before = requests;
    assert.equal(await fetchGleam({ manifest, directory }), executable);
    assert.equal(requests, before);
  });

  it('should refuse an archive whose sha256 is not the pinned one and leave nothing behind', async () => {
    const directory = path.join(work, 'native-mismatch');
    const manifest = writeManifest('manifest-mismatch.json', '0'.repeat(64));

    await assert.rejects(fetchGleam({ manifest, directory }), /sha256/);

    assert.deepEqual(fs.existsSync(directory) ? fs.readdirSync(directory) : [], []);
  });

  it('should name the platform it has no archive for', async () => {
    const manifest = writeManifest('manifest-other.json', archiveSha256);
    await assert.rejects(fetchGleam({ manifest, directory: path.join(work, 'none'), platform: 'plan9', arch: 'x64' }), /no gleam pinned for plan9-x64/);
  });
});
