import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { candidateFolders, commandFor, findToolchain, versionAtLeast } from '../src/main/beam/toolchain.ts';

let root: string | undefined;

afterEach(() => {
  if (root) rmSync(root, { recursive: true, force: true });
  root = undefined;
  vi.unstubAllEnvs();
});

/**
 * A folder with an `elixir` script that answers the probe as one of the given
 * version (on OTP 29 unless given) would, or fails. `systemTools`: it first runs `dirname`, as
 * Homebrew's `elixir` does, which is in /usr/bin.
 */
function fakeElixir(name: string, answer: { version: string; otp?: string } | { fails: string }, { systemTools = false } = {}): string {
  root ??= mkdtempSync(path.join(os.tmpdir(), 'iskorka-toolchain-'));
  const folder = path.join(root, name);
  mkdirSync(folder, { recursive: true });
  const body =
    'fails' in answer
      ? `echo '${answer.fails}' >&2\nexit 1`
      : `echo "erl=/opt/erlang/bin/erl"\necho "elixir=${answer.version}"\necho "otp=${answer.otp ?? '29'}"\necho "erts=17.1.1"`;
  const tools = systemTools ? 'dirname "$0" > /dev/null || exit 1\n' : '';
  writeFileSync(path.join(folder, 'elixir'), `#!/bin/sh\n${tools}${body}\n`);
  chmodSync(path.join(folder, 'elixir'), 0o755);
  return folder;
}

describe('toolchain commands', () => {
  it('should start a .bat through cmd on Windows with its paths quoted, and anything else directly', () => {
    expect(commandFor('C:\\Program Files\\Elixir\\bin\\mix.bat', ['compile', 'C:\\Users\\Ада\\probe.exs'], 'win32')).toEqual({
      file: '"C:\\Program Files\\Elixir\\bin\\mix.bat"',
      args: ['compile', '"C:\\Users\\Ада\\probe.exs"'],
      shell: true,
    });
    expect(commandFor('C:\\erl\\bin\\erl.exe', ['-noinput'], 'win32')).toEqual({ file: 'C:\\erl\\bin\\erl.exe', args: ['-noinput'], shell: false });
    expect(commandFor('/opt/homebrew/bin/elixir', ['/tmp/a b.exs'], 'darwin')).toEqual({ file: '/opt/homebrew/bin/elixir', args: ['/tmp/a b.exs'], shell: false });
  });

  it('should compare versions by their numbers', () => {
    expect(versionAtLeast('1.20.5', '1.20.0')).toBe(true);
    expect(versionAtLeast('1.20.0-rc.1', '1.20.0')).toBe(true);
    expect(versionAtLeast('1.19.9', '1.20.0')).toBe(false);
    expect(versionAtLeast('2.0.0', '1.20.0')).toBe(true);
  });

  it('should look in the shell PATH first, then where version managers put elixir, without repeats', () => {
    const folders = candidateFolders('/a/bin:/opt/homebrew/bin', 'darwin', '/Users/ada');
    expect(folders.slice(0, 2)).toEqual(['/a/bin', '/opt/homebrew/bin']);
    expect(folders).toContain('/Users/ada/.asdf/shims');
    expect(folders).toContain('/Users/ada/.local/share/mise/shims');
    expect(folders.filter((folder) => folder === '/opt/homebrew/bin')).toHaveLength(1);
  });
});

describe.skipIf(process.platform === 'win32')('findToolchain', () => {
  it('should say nothing was found where it looked', async () => {
    root = mkdtempSync(path.join(os.tmpdir(), 'iskorka-toolchain-'));
    const result = await findToolchain({ searchFolders: [root] });
    expect(result).toMatchObject({ ok: false, problem: 'not-found', searched: [root] });
  });

  it('should take the first elixir that answers and is new enough', async () => {
    const old = fakeElixir('old', { version: '1.17.3' });
    const oldOtp = fakeElixir('old-otp', { version: '1.18.4', otp: '26' });
    const broken = fakeElixir('broken', { fails: 'erl: command not found' });
    const good = fakeElixir('good', { version: '1.18.0', otp: '27' });
    const result = await findToolchain({ searchFolders: [old, oldOtp, broken, good] });
    expect(result).toMatchObject({
      ok: true,
      toolchain: { elixir: path.join(good, 'elixir'), mix: path.join(good, 'mix'), erl: '/opt/erlang/bin/erl', elixirVersion: '1.18.0', otpRelease: '27' },
    });
    if (result.ok) expect(result.toolchain.pathEnv.split(':').slice(0, 2)).toEqual(['/opt/erlang/bin', good]);
  });

  it('should tell an elixir that is too old or does not start', async () => {
    expect(await findToolchain({ searchFolders: [fakeElixir('old', { version: '1.17.3' })] })).toMatchObject({
      ok: false,
      problem: 'too-old',
      detail: expect.stringContaining('Elixir 1.17.3'),
    });
    const oldOtp = await findToolchain({ searchFolders: [fakeElixir('old-otp', { version: '1.18.4', otp: '26' })] });
    expect(oldOtp).toMatchObject({ ok: false, problem: 'too-old', detail: expect.stringContaining('Elixir 1.18.4 on Erlang/OTP 26') });
    expect(oldOtp).toMatchObject({ detail: expect.stringContaining('needs Erlang/OTP 27 or newer') });
    expect(await findToolchain({ searchFolders: [fakeElixir('broken', { fails: 'erl: command not found' })] })).toMatchObject({
      ok: false,
      problem: 'broken',
      detail: expect.stringContaining('erl: command not found'),
    });
  });

  it("should give elixir the system's tools when the login shell gave no PATH", async () => {
    // Found in the manual check (2026-11-26): started as Finder starts it, the
    // app did not get the login shell's PATH in time, and Homebrew's elixir
    // stopped at "dirname: command not found". The app's own PATH is launchd's.
    vi.stubEnv('PATH', '/usr/bin:/bin:/usr/sbin:/sbin');
    const homebrew = fakeElixir('homebrew', { version: '1.20.5' }, { systemTools: true });
    const result = await findToolchain({ searchFolders: [homebrew] });
    expect(result).toMatchObject({ ok: true, toolchain: { elixirVersion: '1.20.5' } });
    if (result.ok) expect(result.toolchain.pathEnv.split(':')).toEqual(['/opt/erlang/bin', homebrew, '/usr/bin', '/bin', '/usr/sbin', '/sbin']);
  });

  it('should try only the path from the settings when there is one', async () => {
    const good = fakeElixir('good', { version: '1.20.5' });
    const elsewhere = fakeElixir('elsewhere', { version: '1.20.5' });
    expect(await findToolchain({ configured: path.join(good, 'elixir'), searchFolders: [elsewhere] })).toMatchObject({ ok: true, toolchain: { elixir: path.join(good, 'elixir') } });
    expect(await findToolchain({ configured: path.join(root as string, 'nowhere'), searchFolders: [elsewhere] })).toMatchObject({
      ok: false,
      problem: 'not-found',
    });
  });
});
