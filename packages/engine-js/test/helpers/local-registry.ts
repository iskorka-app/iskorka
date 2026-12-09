import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { create as createTar } from 'tar';

// An npm registry on 127.0.0.1 serving fixture packages, so install tests
// never depend on the network. It answers what pacote
// asks for, a packument per package name and a tarball per version, and the
// search endpoint of the packages panel.

export interface FixturePackage {
  name: string;
  version: string;
  /** Files of the package, by path inside it; package.json is written from the other fields. */
  files: Record<string, string>;
  manifest?: Record<string, unknown>;
}

export interface LocalRegistryOptions {
  /** Holds every tarball back this long: an install that takes a while. */
  tarballDelayMs?: number;
  /** A private registry: every request needs `Authorization: Bearer <token>`. */
  token?: string;
}

export interface LocalRegistry {
  url: string;
  /** Paths of every request served, in order. */
  requests: string[];
  close: () => Promise<void>;
}

interface PublishedVersion {
  manifest: Record<string, unknown>;
  tarball: Buffer;
}

function packTarball(fixture: FixturePackage, manifest: Record<string, unknown>): Buffer {
  const root = mkdtempSync(path.join(os.tmpdir(), 'iskorka-registry-pack-'));
  try {
    const files = { ...fixture.files, 'package.json': JSON.stringify(manifest, null, 2) };
    for (const [file, content] of Object.entries(files)) {
      const filePath = path.join(root, 'package', file);
      mkdirSync(path.dirname(filePath), { recursive: true });
      writeFileSync(filePath, content);
    }
    const tarballPath = path.join(root, 'package.tgz');
    createTar({ gzip: true, portable: true, cwd: root, file: tarballPath, sync: true }, ['package']);
    return readFileSync(tarballPath);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

const tarballFileName = (name: string, version: string): string => `${name.split('/').pop()}-${version}.tgz`;

function searchResponse(packages: Map<string, Map<string, PublishedVersion>>, text: string): object {
  const needle = text.toLowerCase();
  const objects = [...packages].flatMap(([name, versions]) => {
    const latest = [...versions.values()].at(-1)?.manifest ?? {};
    const description = typeof latest.description === 'string' ? latest.description : '';
    const matches = name.toLowerCase().includes(needle) || description.toLowerCase().includes(needle);
    return matches ? [{ package: { name, version: latest.version, description } }] : [];
  });
  return { objects, total: objects.length };
}

export async function startLocalRegistry(fixtures: FixturePackage[], options: LocalRegistryOptions = {}): Promise<LocalRegistry> {
  const packages = new Map<string, Map<string, PublishedVersion>>();
  for (const fixture of fixtures) {
    const manifest = { name: fixture.name, version: fixture.version, ...fixture.manifest };
    const versions = packages.get(fixture.name) ?? new Map<string, PublishedVersion>();
    versions.set(fixture.version, { manifest, tarball: packTarball(fixture, manifest) });
    packages.set(fixture.name, versions);
  }

  const requests: string[] = [];
  const server = createServer((request, response) => {
    const url = new URL(request.url ?? '/', 'http://registry');
    const pathname = decodeURIComponent(url.pathname);
    requests.push(pathname);
    if (options.token && request.headers.authorization !== `Bearer ${options.token}`) {
      return void response.writeHead(401, { 'content-type': 'application/json' }).end('{"error":"Unauthorized"}');
    }
    if (pathname === '/-/v1/search') {
      return void response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(searchResponse(packages, url.searchParams.get('text') ?? '')));
    }
    const tarball = /^\/(.+)\/-\/[^/]+-(\d[^/]*)\.tgz$/.exec(pathname);
    if (tarball) {
      const published = packages.get(tarball[1] ?? '')?.get(tarball[2] ?? '');
      if (!published) return void response.writeHead(404).end();
      const send = () => response.writeHead(200, { 'content-type': 'application/octet-stream' }).end(published.tarball);
      return void (options.tarballDelayMs ? setTimeout(send, options.tarballDelayMs) : send());
    }
    const versions = packages.get(pathname.slice(1));
    if (!versions) return void response.writeHead(404, { 'content-type': 'application/json' }).end('{"error":"Not found"}');
    const address = server.address() as AddressInfo;
    const base = `http://127.0.0.1:${address.port}`;
    const packument = {
      name: pathname.slice(1),
      'dist-tags': { latest: [...versions.keys()].at(-1) },
      versions: Object.fromEntries(
        [...versions].map(([version, { manifest, tarball }]) => [
          version,
          {
            ...manifest,
            dist: {
              tarball: `${base}/${manifest.name}/-/${tarballFileName(String(manifest.name), version)}`,
              integrity: `sha512-${createHash('sha512').update(tarball).digest('base64')}`,
              shasum: createHash('sha1').update(tarball).digest('hex'),
            },
          },
        ]),
      ),
    };
    response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(packument));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}/`,
    requests,
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}
