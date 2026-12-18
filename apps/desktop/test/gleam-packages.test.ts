import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, globSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { vendorPaths, vendoredPackageVersions } from '@iskorka/engine-gleam/vendor';

import { writeStdlibPackage } from '../../../packages/engine-gleam/test/helpers/stdlib-package.ts';
import { GleamPackageStore } from '../src/main/gleam-packages.ts';
import { gleamProgressText } from '../src/shared/gleam-packages.ts';
import type { GleamPackagesProgress } from '../src/shared/gleam-packages.ts';

// The package store of Gleam tabs, with the native gleam the app ships.
// Fixtures are path dependencies, so only the test marked as such needs
// hex.pm.

const REPOSITORY = fileURLToPath(new URL('../../../', import.meta.url));
const FIXTURES = path.join(REPOSITORY, 'packages', 'engine-gleam', 'test', 'fixtures', 'packages');
const GLEAM = path.join(REPOSITORY, 'packages', 'engine-gleam', 'native', `${process.platform}-${process.arch}`, process.platform === 'win32' ? 'gleam.exe' : 'gleam');
/** The packages the app vendors, at their versions: what the app pins. */
const PINNED = vendoredPackageVersions(JSON.parse(readFileSync(vendorPaths.manifest, 'utf8')));
/** A store before the app vendored gleam_stdlib 1.3: what an update finds in a profile. */
const OLD_STORE = 'name = "iskorka_packages"\nversion = "1.0.0"\n\n[dependencies]\ngleam_stdlib = "1.2.0"\ngleam_erlang = "1.3.0"\ngleam_otp = "1.3.0"\ngleam_json = ">= 3.1.0 and < 4.0.0"\n';
/** A proxy nobody listens on: gleam fails at once instead of reaching hex.pm. */
const DEAD_PROXY = { HTTPS_PROXY: 'http://127.0.0.1:9', https_proxy: 'http://127.0.0.1:9', HTTP_PROXY: 'http://127.0.0.1:9', http_proxy: 'http://127.0.0.1:9', NO_PROXY: '', no_proxy: '' };
const GLEAM_TIMEOUT_MS = 120_000;

const work = mkdtempSync(path.join(os.tmpdir(), 'iskorka-gleam-store-'));

beforeAll(() => {
  execFileSync(process.execPath, [path.join(REPOSITORY, 'scripts', 'fetch-gleam.mjs')], { stdio: ['ignore', 'ignore', 'inherit'] });
}, GLEAM_TIMEOUT_MS);

afterAll(() => rmSync(work, { recursive: true, force: true }));

/** A store whose gleam.toml has the fixtures a and b as path dependencies, beside them. */
function fixtureStore(name: string, environment: Record<string, string> = {}): GleamPackageStore {
  const folder = path.join(work, name);
  cpSync(FIXTURES, folder, { recursive: true });
  const root = path.join(folder, 'store');
  mkdirSync(path.join(root, 'src'));
  return new GleamPackageStore({ root, gleam: GLEAM, pinned: PINNED, environment: async () => environment });
}

describe('Gleam package store', () => {
  it('should list what the user installed with the versions gleam chose, and not the pinned packages', async () => {
    const store = fixtureStore('list');
    writeFileSync(path.join(store.root, 'gleam.toml'), 'name = "store"\nversion = "1.0.0"\n\n[dependencies]\ngleam_stdlib = "1.2.0"\nlustre = ">= 5.8.0 and < 6.0.0"\na = { path = "../a" }\n\n[dev_dependencies]\nb = { path = "../b" }\n');
    writeFileSync(
      path.join(store.root, 'manifest.toml'),
      'packages = [\n  { name = "gleam_stdlib", version = "1.2.0", build_tools = ["gleam"], requirements = [], source = "hex", outer_checksum = "00" },\n  { name = "lustre", version = "5.8.1", build_tools = ["gleam"], requirements = [], source = "hex", outer_checksum = "00" },\n]\n',
    );

    expect(await store.list()).toEqual({
      ok: true,
      installed: [
        { name: 'a', requirement: '{ path = "../a" }', version: null },
        { name: 'lustre', requirement: '>= 5.8.0 and < 6.0.0', version: '5.8.1' },
      ],
    });
  });

  it('should remove a package and build the rest', async () => {
    const store = fixtureStore('remove');
    writeFileSync(path.join(store.root, 'gleam.toml'), 'name = "store"\nversion = "1.0.0"\n\n[dependencies]\na = { path = "../a" }\nb = { path = "../b" }\n');

    const result = await store.remove(['a']);

    expect(result).toEqual({ ok: true, installed: [{ name: 'b', requirement: '{ path = "../b" }', version: '1.0.0' }] });
    expect(existsSync(path.join(store.javascriptBuild, 'b', '_gleam_artefacts'))).toBe(true);
  }, GLEAM_TIMEOUT_MS);

  // gleam reaches hex.pm through the app's environment variables, as the
  // user set them: a dead proxy there fails the install.
  it("should give gleam the app's environment, and gleam's text when a change fails", async () => {
    const store = fixtureStore('failed', { ...DEAD_PROXY, FORCE_COLOR: '1' });
    writeFileSync(path.join(store.root, 'gleam.toml'), 'name = "store"\nversion = "1.0.0"\n\n[dependencies]\na = { path = "../a" }\nb = { path = "../b" }\n');
    expect((await store.remove(['b'])).ok).toBe(true);
    const files = ['gleam.toml', 'manifest.toml'].map((file) => path.join(store.root, file));
    const before = files.map((file) => readFileSync(file, 'utf8'));

    const result = await store.install(['gleam_json']);

    expect(result.ok).toBe(false);
    expect(result.ok ? '' : result.error.message).toMatch(/Dependency resolution failed[\s\S]*gleam_json/);
    // gleam colours its text with FORCE_COLOR set (a terminal, Playwright), even into a pipe: the panel shows plain text.
    expect(result.ok ? '' : result.error.message).not.toContain('\u001b[');
    // gleam names only the request that failed: the panel says what to check.
    expect(result.ok ? '' : result.error.message).toMatch(/\n\nCould not reach Hex\. Check the network, or set HTTPS_PROXY in the Environment variables panel\.$/);
    expect(files.map((file) => readFileSync(file, 'utf8'))).toEqual(before);
  }, GLEAM_TIMEOUT_MS);

  it('should put both files back when the build fails after gleam changed them', async () => {
    const store = fixtureStore('build-fails');
    writeFileSync(path.join(store.root, 'gleam.toml'), 'name = "store"\nversion = "1.0.0"\n\n[dependencies]\na = { path = "../a" }\nb = { path = "../b" }\n');
    execFileSync(GLEAM, ['build', '--target', 'javascript'], { cwd: store.root, stdio: 'pipe' });
    writeFileSync(path.join(store.root, '..', 'b', 'src', 'b.gleam'), 'pub fn broken() -> Int {\n  "not an Int"\n}\n');
    const files = ['gleam.toml', 'manifest.toml'].map((file) => path.join(store.root, file));
    const before = files.map((file) => readFileSync(file, 'utf8'));

    const result = await store.remove(['a']);

    expect(result.ok ? '' : result.error.message).toContain('Type mismatch');
    expect(files.map((file) => readFileSync(file, 'utf8'))).toEqual(before);
  }, GLEAM_TIMEOUT_MS);

  it('should start the project with the pinned packages and an empty src/ on the first change', async () => {
    const root = path.join(work, 'fresh', 'store');
    const store = new GleamPackageStore({ root, gleam: GLEAM, pinned: PINNED, environment: async () => DEAD_PROXY });

    await store.install(['gleam_json']);

    const toml = readFileSync(path.join(root, 'gleam.toml'), 'utf8');
    expect(toml).toContain(`gleam_stdlib = "${PINNED.gleam_stdlib}"\ngleam_erlang = "${PINNED.gleam_erlang}"\ngleam_otp = "${PINNED.gleam_otp}"\n`);
    expect(existsSync(path.join(root, 'src'))).toBe(true);
  }, GLEAM_TIMEOUT_MS);

  it('should answer with the reason when the store cannot be written', async () => {
    const blocked = path.join(work, 'blocked');
    writeFileSync(blocked, 'a file where the store would be');
    const store = new GleamPackageStore({ root: path.join(blocked, 'store'), gleam: GLEAM, pinned: PINNED, environment: async () => ({}) });

    const result = await store.install(['gleam_json']);

    expect(result.ok ? '' : result.error).toMatchObject({ code: 'EGLEAM', message: expect.stringMatching(/ENOTDIR|EEXIST|ENOENT/) });
  });

  // Tests cannot reach hex.pm: a package can come from a folder instead.
  it('should install a package from its folder when the store is given one for that name', async () => {
    const folder = path.join(work, 'local');
    cpSync(FIXTURES, folder, { recursive: true });
    const root = path.join(folder, 'store');
    mkdirSync(path.join(root, 'src'));
    writeFileSync(path.join(root, 'gleam.toml'), 'name = "store"\nversion = "1.0.0"\n\n[dependencies]\n');
    const store = new GleamPackageStore({ root, gleam: GLEAM, pinned: PINNED, environment: async () => DEAD_PROXY, localPackages: { a: path.join(folder, 'a'), b: path.join(folder, 'b') } });

    const result = await store.install(['a']);

    expect(result.ok ? result.installed.map(({ name, version }) => `${name} ${version}`) : result.error.message).toEqual(['a 1.0.0']);
    expect(existsSync(path.join(store.javascriptBuild, 'a', '_gleam_artefacts'))).toBe(true);
    expect((await store.install(['b'])).ok).toBe(true);
    expect((await store.remove(['a'])).ok).toBe(true);
    expect(await store.list()).toMatchObject({ ok: true, installed: [{ name: 'b', version: '1.0.0' }] });
  }, GLEAM_TIMEOUT_MS);

  it('should not install or remove a package the app comes with', async () => {
    const store = fixtureStore('pinned');
    expect(await store.install(['gleam_stdlib@1'])).toEqual({ ok: false, error: { code: 'EINVALIDSPEC', message: 'gleam_stdlib comes with the app.' } });
    expect(await store.remove(['gleam_erlang', 'gleam_otp'])).toEqual({ ok: false, error: { code: 'EINVALIDSPEC', message: 'gleam_erlang, gleam_otp come with the app.' } });
  });

  it('should report the step a change is at, and null once it is over', async () => {
    const steps: Array<GleamPackagesProgress | null> = [];
    const store = new GleamPackageStore({ root: path.join(work, 'steps', 'store'), gleam: GLEAM, pinned: PINNED, environment: async () => DEAD_PROXY, onProgress: (progress) => steps.push(progress) });

    await store.install(['gleam_json']);

    expect(steps).toEqual([{ action: 'install', target: 'gleam_json', step: 'resolve' }, null]);
  }, GLEAM_TIMEOUT_MS);

  // On quit: a gleam left running would go on writing the store after the app is gone.
  it('should stop a change in progress, putting both files back, and refuse the next one', async () => {
    // Windows resets the socket of the gleam it kills.
    const silent = net.createServer((socket) => socket.on('error', () => undefined));
    await new Promise<void>((resolve) => silent.listen(0, '127.0.0.1', resolve));
    const proxy = `http://127.0.0.1:${(silent.address() as AddressInfo).port}`;
    const store = fixtureStore('stop', { ...DEAD_PROXY, HTTPS_PROXY: proxy, https_proxy: proxy });
    writeFileSync(path.join(store.root, 'gleam.toml'), 'name = "store"\nversion = "1.0.0"\n\n[dependencies]\na = { path = "../a" }\n');
    expect((await store.list()).ok).toBe(true);
    const before = readFileSync(path.join(store.root, 'gleam.toml'), 'utf8');
    const started = Date.now();

    const installing = store.install(['gleam_json']);
    await new Promise((resolve) => setTimeout(resolve, 1_000));
    store.stop();

    expect((await installing).ok).toBe(false);
    expect(Date.now() - started).toBeLessThan(20_000);
    expect(readFileSync(path.join(store.root, 'gleam.toml'), 'utf8')).toBe(before);
    expect(await store.remove(['a'])).toMatchObject({ ok: false });
    silent.close();
  }, GLEAM_TIMEOUT_MS);

  // A build stopped by quitting leaves the packages half compiled: Gleam tabs would not find their modules.
  it('should build again on recovery when the last build did not finish, and only then', async () => {
    const folder = path.join(work, 'recover');
    cpSync(FIXTURES, folder, { recursive: true });
    const root = path.join(folder, 'store');
    mkdirSync(path.join(root, 'src'));
    writeFileSync(path.join(root, 'gleam.toml'), 'name = "store"\nversion = "1.0.0"\n\n[dependencies]\n');
    const local = new GleamPackageStore({ root, gleam: GLEAM, pinned: PINNED, environment: async () => DEAD_PROXY, localPackages: { a: path.join(folder, 'a') } });
    expect((await local.install(['a'])).ok).toBe(true);
    expect(await local.recover()).toEqual({ rebuilt: false });
    rmSync(path.join(local.javascriptBuild, 'a'), { recursive: true });
    rmSync(path.join(local.javascriptBuild, 'iskorka-build.json'));

    expect(await local.recover()).toEqual({ rebuilt: true });

    expect(existsSync(path.join(local.javascriptBuild, 'a', '_gleam_artefacts'))).toBe(true);
    expect(await local.recover()).toEqual({ rebuilt: false });
  }, GLEAM_TIMEOUT_MS);

  // An app update that vendors a newer stdlib: the store must build against the one the compiler has.
  it('should keep the store as it was, and say so, when moving it to the vendored versions fails', async () => {
    const root = path.join(work, 'old-offline', 'store');
    mkdirSync(path.join(root, 'src'), { recursive: true });
    writeFileSync(path.join(root, 'gleam.toml'), OLD_STORE);
    writeFileSync(
      path.join(root, 'manifest.toml'),
      [
        'packages = [',
        '  { name = "gleam_erlang", version = "1.3.0", build_tools = ["gleam"], requirements = ["gleam_stdlib"], otp_app = "gleam_erlang", source = "hex", outer_checksum = "1124AD3AA21143E5AF0FC5CF3D9529F6DB8CA03E43A55711B60B6B7B3874375C" },',
        '  { name = "gleam_json", version = "3.1.0", build_tools = ["gleam"], requirements = ["gleam_stdlib"], otp_app = "gleam_json", source = "hex", outer_checksum = "00" },',
        '  { name = "gleam_otp", version = "1.3.0", build_tools = ["gleam"], requirements = ["gleam_erlang", "gleam_stdlib"], otp_app = "gleam_otp", source = "hex", outer_checksum = "DE4CA6850842F0266EE95317A25DD6A0A0F20CDFAB7C0ADC2E63251D7C3C72EC" },',
        '  { name = "gleam_stdlib", version = "1.2.0", build_tools = ["gleam"], requirements = [], otp_app = "gleam_stdlib", source = "hex", outer_checksum = "93D27B978967D61211E06BB1F1062BCF36B6E546F67A575EFA928605F467AF65" },',
        ']',
        '',
        '[requirements]',
        'gleam_erlang = { version = "1.3.0" }',
        'gleam_json = { version = ">= 3.1.0 and < 4.0.0" }',
        'gleam_otp = { version = "1.3.0" }',
        'gleam_stdlib = { version = "1.2.0" }',
        '',
      ].join('\n'),
    );
    const store = new GleamPackageStore({ root, gleam: GLEAM, pinned: PINNED, environment: async () => DEAD_PROXY });

    const recovered = await store.recover();

    expect(recovered.rebuilt).toBe(false);
    expect(readFileSync(path.join(root, 'gleam.toml'), 'utf8')).toBe(OLD_STORE);
    const listed = await store.list();
    expect(listed.ok && listed.problem?.message).toMatch(new RegExp(`^Could not move the packages to gleam_stdlib ${PINNED.gleam_stdlib.replaceAll('.', '\\.')}[^]*Could not reach Hex`));
  }, GLEAM_TIMEOUT_MS);

  it('should name the step in the panel', () => {
    expect(gleamProgressText({ action: 'install', target: 'lustre', step: 'resolve' })).toBe('Installing lustre…');
    expect(gleamProgressText({ action: 'install', target: 'lustre', step: 'javascript' })).toBe('Installing lustre: compiling for JavaScript…');
    expect(gleamProgressText({ action: 'remove', target: 'lustre', step: 'erlang' })).toBe('Removing lustre: compiling for Erlang…');
    expect(gleamProgressText({ action: 'install', target: 'mist', step: 'rebar3' })).toBe('Installing mist: getting rebar3…');
    expect(gleamProgressText({ action: 'rebuild', target: null, step: 'javascript' })).toBe('Rebuilding the packages: compiling for JavaScript…');
  });

  it('network: should move a store to the versions the app vendors on recovery', async () => {
    const root = path.join(work, 'old-hex', 'store');
    mkdirSync(path.join(root, 'src'), { recursive: true });
    writeFileSync(path.join(root, 'gleam.toml'), OLD_STORE);
    execFileSync(GLEAM, ['build', '--target', 'javascript'], { cwd: root, stdio: 'pipe' });
    const store = new GleamPackageStore({ root, gleam: GLEAM, pinned: PINNED, environment: async () => ({}) });

    expect(await store.recover()).toEqual({ rebuilt: true });

    expect(readFileSync(path.join(root, 'gleam.toml'), 'utf8')).toContain(`gleam_stdlib = "${PINNED.gleam_stdlib}"\n`);
    expect(readFileSync(path.join(root, 'manifest.toml'), 'utf8')).toContain(`name = "gleam_stdlib", version = "${PINNED.gleam_stdlib}"`);
    expect(await store.list()).toMatchObject({ ok: true, installed: [{ name: 'gleam_json' }] });
  }, GLEAM_TIMEOUT_MS);

  // The one test that reaches hex.pm.
  it('network: should install a Hex package with gleam add, keeping the pinned stdlib', async () => {
    const root = path.join(work, 'hex', 'store');
    const store = new GleamPackageStore({ root, gleam: GLEAM, pinned: PINNED, environment: async () => ({}) });

    const result = await store.install(['gleam_json']);

    expect(result.ok ? result.installed.map(({ name }) => name) : result.error.message).toEqual(['gleam_json']);
    expect(readFileSync(path.join(root, 'manifest.toml'), 'utf8')).toContain(`name = "gleam_stdlib", version = "${PINNED.gleam_stdlib}"`);
    expect(existsSync(path.join(store.javascriptBuild, 'gleam_json', 'gleam', 'json.mjs'))).toBe(true);
  }, GLEAM_TIMEOUT_MS);
});

/** Whether erlc is on this machine's PATH: gleam compiles Erlang with it. */
const erlcOnPath = (process.env.PATH ?? '').split(path.delimiter).some((folder) => existsSync(path.join(folder, process.platform === 'win32' ? 'erlc.exe' : 'erlc')));

const REBAR3_NAMES = process.platform === 'win32' ? ['rebar3', 'rebar3.cmd', 'rebar3.exe'] : ['rebar3'];

/** The real file of a program on this machine's PATH (elixir.bat, erl.exe on Windows), if it is there. */
function onPath(name: string): string | undefined {
  const names = process.platform === 'win32' ? [`${name}.bat`, `${name}.exe`] : [name];
  for (const folder of (process.env.PATH ?? '').split(path.delimiter)) {
    const found = names.map((file) => path.join(folder, file)).find((file) => existsSync(file));
    if (found) return realpathSync(found);
  }
  return undefined;
}

describe.skipIf(!erlcOnPath)('Gleam package store on the BEAM', () => {
  /** A store whose folders give points and the vendored stdlib, built for Erlang with this machine's erlc as the toolchain `key`. */
  function erlangStore(name: string, key: { current: string }, onProgress?: (progress: GleamPackagesProgress | null) => void): GleamPackageStore {
    const folder = path.join(work, name);
    cpSync(path.join(FIXTURES, 'points'), path.join(folder, 'points'), { recursive: true });
    writeStdlibPackage(path.join(folder, 'gleam_stdlib'));
    const root = path.join(folder, 'store');
    mkdirSync(path.join(root, 'src'), { recursive: true });
    writeFileSync(path.join(root, 'gleam.toml'), 'name = "store"\nversion = "1.0.0"\n\n[dependencies]\ngleam_stdlib = { path = "../gleam_stdlib" }\n');
    return new GleamPackageStore({
      root,
      gleam: GLEAM,
      pinned: PINNED,
      environment: async () => DEAD_PROXY,
      localPackages: { points: path.join(folder, 'points') },
      erlang: async () => ({ env: { PATH: process.env.PATH ?? '' }, key: key.current }),
      ...(onProgress ? { onProgress } : {}),
    });
  }

  it('should build for Erlang too when the app has an Erlang toolchain', async () => {
    const store = erlangStore('erlang-install', { current: 'otp' });

    expect((await store.install(['points'])).ok).toBe(true);

    expect(existsSync(path.join(store.root, 'build', 'dev', 'erlang', 'points', 'ebin', 'points.beam'))).toBe(true);
  }, GLEAM_TIMEOUT_MS);

  it('should report compiling for JavaScript, then for Erlang', async () => {
    const steps: Array<GleamPackagesProgress | null> = [];
    const store = erlangStore('erlang-steps', { current: 'otp' }, (progress) => steps.push(progress));

    expect((await store.install(['points'])).ok).toBe(true);

    expect(steps).toEqual([{ action: 'install', target: 'points', step: 'javascript' }, { action: 'install', target: 'points', step: 'erlang' }, null]);
  }, GLEAM_TIMEOUT_MS);

  it('should build for Erlang again only when the toolchain or the packages changed', async () => {
    const key = { current: 'otp-a' };
    const store = erlangStore('erlang-again', key);
    expect((await store.install(['points'])).ok).toBe(true);
    const toolchain = async (): Promise<{ env: Record<string, string>; key: string }> => ({ env: { PATH: process.env.PATH ?? '' }, key: key.current });

    expect(await store.ensureErlang(await toolchain())).toEqual({ built: false });
    key.current = 'otp-b';
    expect(await store.ensureErlang(await toolchain())).toEqual({ built: true });
    expect(await store.ensureErlang(await toolchain())).toEqual({ built: false });
  }, GLEAM_TIMEOUT_MS);

  // CI installs no rebar3: Erlang packages build with the one Mix installs into the app's MIX_HOME.
  it.skipIf(!onPath('elixir'))("network: should build a package that rebar3 builds without rebar3 on the PATH, with Mix's", async () => {
    const elixir = onPath('elixir') ?? '';
    const erl = onPath('erl') ?? '';
    // erl's and elixir's own folders: Homebrew links rebar3 into the folder where it links them.
    const folders = [path.dirname(erl), path.dirname(elixir), ...(process.env.PATH ?? '').split(path.delimiter).filter((folder) => !REBAR3_NAMES.some((name) => existsSync(path.join(folder, name))))];
    const mixHome = path.join(work, 'rebar3', 'mix-home');
    const steps: Array<GleamPackagesProgress | null> = [];
    const store = new GleamPackageStore({
      root: path.join(work, 'rebar3', 'store'),
      gleam: GLEAM,
      pinned: PINNED,
      environment: async () => ({}),
      erlang: async () => ({ env: { PATH: folders.join(path.delimiter), MIX_HOME: mixHome }, key: 'otp', elixir }),
      onProgress: (progress) => steps.push(progress),
    });

    const result = await store.install(['hpack_erl']);

    expect(result.ok ? result.installed.map(({ name }) => name) : result.error.message).toEqual(['hpack_erl']);
    expect(existsSync(path.join(store.root, 'build', 'dev', 'erlang', 'hpack', 'ebin', 'hpack.beam'))).toBe(true);
    expect(globSync('elixir/*/rebar3', { cwd: mixHome })).toHaveLength(1);
    expect(steps.map((progress) => progress?.step ?? null)).toEqual(['resolve', 'javascript', 'rebar3', 'erlang', null]);
  }, GLEAM_TIMEOUT_MS);

  it('should have nothing to build for Erlang before anything is installed', async () => {
    const store = new GleamPackageStore({ root: path.join(work, 'erlang-empty', 'store'), gleam: GLEAM, pinned: PINNED, environment: async () => ({}) });
    expect(await store.ensureErlang({ env: {}, key: 'otp' })).toEqual({ built: false });
  });
});
