import { cpSync, existsSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';

import { vendorPaths } from '@iskorka/engine-gleam/vendor';

import { buildKey, ensureRunner, handshake } from '../src/main/beam/runner-build.ts';
import { findToolchain } from '../src/main/beam/toolchain.ts';

// Against the Elixir on this machine; skipped where there is none.
const SOURCES = fileURLToPath(new URL('../../../engines/beam', import.meta.url));
const GLEAM_ERLANG = vendorPaths.erlangModules;
const found = await findToolchain({ searchFolders: (process.env.PATH ?? '').split(path.delimiter) });
const cache = mkdtempSync(path.join(os.tmpdir(), 'iskorka-runner-build-'));

afterAll(() => rmSync(cache, { recursive: true, force: true }));

const mtime = (file: string): number | null => (existsSync(file) ? statSync(file).mtimeMs : null);

describe.skipIf(!found.ok)('ensureRunner', () => {
  const toolchain = found.ok ? found.toolchain : (undefined as never);

  it('should compile the runner into the cache once, however many ask, and leave the sources and ~/.mix alone', async () => {
    const mixHome = path.join(os.homedir(), '.mix');
    const before = { mix: mtime(mixHome), build: mtime(path.join(SOURCES, '_build')) };
    const [first, second] = await Promise.all([ensureRunner({ toolchain, sources: SOURCES, gleamErlang: GLEAM_ERLANG, cache }), ensureRunner({ toolchain, sources: SOURCES, gleamErlang: GLEAM_ERLANG, cache })]);
    expect(second).toEqual(first);
    expect(first.folder.startsWith(cache)).toBe(true);
    expect(existsSync(path.join(first.folder, 'ok'))).toBe(true);
    // Elixir prints the paths with forward slashes on Windows too.
    const slashed = (file: string): string => file.replaceAll('\\', '/').toLowerCase();
    expect(first.launch.args.some((arg) => slashed(arg).startsWith(slashed(path.join(first.folder, 'build'))))).toBe(true);
    expect(readdirSync(cache).filter((entry) => entry.includes('.tmp-'))).toEqual([]);
    expect({ mix: mtime(mixHome), build: mtime(path.join(SOURCES, '_build')) }).toEqual(before);
  }, 120_000);

  it('should take a built runner from the cache, and start it', async () => {
    const started = performance.now();
    const build = await ensureRunner({ toolchain, sources: SOURCES, gleamErlang: GLEAM_ERLANG, cache });
    expect(performance.now() - started).toBeLessThan(500);
    await handshake(build.launch, build.folder);
  }, 60_000);

  it('should build Gleam\'s libraries into the runner, and build again when they change', async () => {
    const build = await ensureRunner({ toolchain, sources: SOURCES, gleamErlang: GLEAM_ERLANG, cache });
    const ebin = path.join(build.folder, 'build', 'lib', 'beam_runner', 'ebin');
    expect(['gleam_stdlib.beam', 'gleam@list.beam', 'gleam@erlang@process.beam', 'gleam@otp@actor.beam'].filter((file) => !existsSync(path.join(ebin, file)))).toEqual([]);
    const changed = mkdtempSync(path.join(os.tmpdir(), 'iskorka-gleam-erl-'));
    try {
      cpSync(GLEAM_ERLANG, changed, { recursive: true });
      writeFileSync(path.join(changed, 'gleam@list.erl'), '-module(gleam@list).\n');
      expect(await buildKey(toolchain, SOURCES, changed)).not.toBe(await buildKey(toolchain, SOURCES, GLEAM_ERLANG));
    } finally {
      rmSync(changed, { recursive: true, force: true });
    }
  }, 120_000);

  it('should build again when the ok mark is missing, as after a build cut short', async () => {
    const build = await ensureRunner({ toolchain, sources: SOURCES, gleamErlang: GLEAM_ERLANG, cache });
    rmSync(path.join(build.folder, 'ok'));
    const again = await ensureRunner({ toolchain, sources: SOURCES, gleamErlang: GLEAM_ERLANG, cache });
    expect(existsSync(path.join(again.folder, 'ok'))).toBe(true);
  }, 120_000);
});
