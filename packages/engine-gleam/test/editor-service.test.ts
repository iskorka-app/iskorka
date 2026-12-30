import { cpSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';

import type { CompileTarget } from '../src/compiler.ts';
import { GleamEditorService } from '../src/editor-service.ts';
import type { EditorCompletion, EditorDefinition, EditorQuery } from '../src/editor-service.ts';
import { hostGleamPath } from '../src/native-gleam.ts';
import { vendorPaths } from '../src/vendor.ts';
import { writeStdlibPackage } from './helpers/stdlib-package.ts';

// The real language server of the host's gleam. It fails by answering nothing,
// so every test asks for a name that must be there.

const FIXTURES = fileURLToPath(new URL('./fixtures/packages/', import.meta.url));

const folders: string[] = [];
const services: GleamEditorService[] = [];
let logged: string[] = [];

afterEach(async () => {
  await Promise.all(services.splice(0).map((service) => service.stop()));
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  logged = [];
});

/** A profile whose path has a space and a letter outside ASCII, as a user's may. */
function newProfile(): string {
  const folder = mkdtempSync(path.join(os.tmpdir(), 'iskorka editor é-'));
  folders.push(folder);
  return folder;
}

function serviceIn(profile: string, gleam = hostGleamPath()): GleamEditorService {
  const service = new GleamEditorService({
    gleam,
    folders: { javascript: path.join(profile, 'gleam-editor'), erlang: path.join(profile, 'gleam-editor-beam') },
    packages: path.join(profile, 'gleam-packages'),
    vendor: vendorPaths,
    onProblem: (message) => logged.push(message),
  });
  services.push(service);
  return service;
}

/** A store as an install leaves it, with fixture `points` in it as a path dependency. */
function writeStore(profile: string): void {
  cpSync(path.join(FIXTURES, 'points'), path.join(profile, 'fixtures', 'points'), { recursive: true });
  writeStdlibPackage(path.join(profile, 'fixtures', 'gleam_stdlib'));
  const store = path.join(profile, 'gleam-packages');
  mkdirSync(path.join(store, 'src'), { recursive: true });
  writeFileSync(
    path.join(store, 'gleam.toml'),
    'name = "iskorka_packages"\nversion = "1.0.0"\n\n[dependencies]\npoints = { path = "../fixtures/points" }\ngleam_stdlib = { path = "../fixtures/gleam_stdlib" }\n',
  );
  execFileSync(hostGleamPath(), ['build', '--target', 'javascript'], { cwd: store, stdio: 'pipe' });
}

/** A query at `|@` in the code. */
function queryAt(marked: string): EditorQuery {
  const before = marked.slice(0, marked.indexOf('|@')).split('\n');
  return { tab: 'tab', source: marked.replace('|@', ''), position: { line: before.length - 1, character: before.at(-1)?.length ?? 0 }, target: 'javascript' };
}

async function complete(service: GleamEditorService, marked: string, target: CompileTarget = 'javascript', tab = 'tab'): Promise<EditorCompletion[]> {
  return service.complete({ ...queryAt(marked), tab, target });
}

const labels = (completions: EditorCompletion[]): string[] => completions.map(({ label }) => label);

describe('completion in a Gleam tab', () => {
  it("should offer a stdlib module's functions with their types and docs, with no package installed", async () => {
    const completions = await complete(serviceIn(newProfile()), 'import gleam/list\nlet a = 1\nlist.|@');

    const map = completions.find(({ label }) => label === 'list.map');
    expect(map).toMatchObject({ text: 'list.map', detail: 'fn(List(a), fn(a) -> b) -> List(b)', range: { start: { line: 2, character: 0 }, end: { line: 2, character: 5 } }, edits: [] });
    expect(map?.documentation).toContain('Returns a new list');
    expect(logged).toEqual([]);
  });

  it("should offer a record's fields inside a function not closed yet", async () => {
    const completions = await complete(serviceIn(newProfile()), 'import gleam/list\npub type User {\n  User(name: String, age: Int)\n}\nlet users = [User("Ann", 31)]\nusers |> list.map(fn(u) { u.|@');

    expect(labels(completions).sort()).toEqual(['age', 'name']);
  });

  it('should import the module of a name it completes at the top of the tab', async () => {
    const service = serviceIn(newProfile());

    const [onlyStatements] = await complete(service, 'let a = 1\ndict.|@');
    expect(onlyStatements?.edits).toEqual([{ range: { start: { line: 0, character: 0 }, end: { line: 0, character: 0 } }, text: expect.stringMatching(/^import gleam\/dict\n/) }]);
  });

  it('should offer the modules to import, those of the BEAM only on the BEAM', async () => {
    const service = serviceIn(newProfile());

    const onJavaScript = labels(await complete(service, 'import |@'));
    expect(onJavaScript).toContain('gleam/list');
    expect(onJavaScript.filter((label) => /^gleam\/(erlang|otp)\//.test(label))).toEqual([]);
    expect(labels(await complete(service, 'process.|@'))).toEqual([]);

    const onBeam = labels(await complete(service, 'import |@', 'erlang'));
    expect(onBeam).toContain('gleam/erlang/process');
    expect(onBeam).toContain('gleam/otp/actor');
    expect(onBeam.filter((label) => label.includes('internal'))).toEqual([]);
    expect(labels(await complete(service, 'process.|@', 'erlang'))).toContain('process.spawn');
  });

  it('should offer nothing where a new name is being made up', async () => {
    const service = serviceIn(newProfile());
    const offered = async (marked: string): Promise<[string, boolean]> => [marked, (await complete(service, marked)).length > 0];

    for (const naming of ['let na|@', 'fn na|@', 'pub fn na|@', 'const na|@', 'pub type Na|@', 'use na|@', 'import gleam/list as li|@']) expect(await offered(naming)).toEqual([naming, false]);
    for (const using of ['let a = na|@', 'fn f(a: In|@) { a }', 'import gleam/list.{type Co|@}', 'na|@']) expect(await offered(using)).toEqual([using, true]);
  });

  it('should answer several tabs at once, each from its own code', async () => {
    const service = serviceIn(newProfile());

    const [first, second] = await Promise.all([complete(service, 'let apple = 1\nap|@', 'javascript', 'first'), complete(service, 'let pear = 1\npe|@', 'javascript', 'second')]);

    expect(labels(first)).toContain('apple');
    expect(labels(first)).not.toContain('pear');
    expect(labels(second)).toContain('pear');
  });

  it("should not offer another tab's names in code that does not parse", async () => {
    const service = serviceIn(newProfile());
    expect(labels(await complete(service, 'pub type Fruit {\n  Pear\n}\nPe|@', 'javascript', 'first'))).toContain('Pear');

    expect(labels(await complete(service, 'let a = 1\nPe|@\nlet = 2', 'javascript', 'second'))).not.toContain('Pear');
  });
});

describe('types in a Gleam tab', () => {
  it("should tell a function's type and docs, on the tab's own line", async () => {
    const hover = await serviceIn(newProfile()).hover(queryAt('let a = [1]\nimport gleam/list\nlist.m|@ap(a, fn(x) { x })'));

    expect(hover?.text).toContain('fn(List(Int), fn(Int) -> Int) -> List(Int)');
    expect(hover?.text).toContain('Returns a new list');
    expect(hover?.range).toEqual({ start: { line: 2, character: 0 }, end: { line: 2, character: 8 } });
  });

  it('should tell the type of a variable, and nothing where there is no name', async () => {
    const service = serviceIn(newProfile());

    expect((await service.hover(queryAt('let nam|@es = ["a"]\nnames')))?.text).toContain('List(String)');
    expect(await service.hover(queryAt('let a = 1\n|@\n'))).toBeNull();
  });

  it('should tell which argument of a call not closed yet is being typed', async () => {
    const service = serviceIn(newProfile());

    const signature = await service.signature(queryAt('import gleam/int\nint.add(1, |@'));
    expect(signature).toMatchObject({ activeParameter: 1, documentation: expect.stringContaining('Adds two integers') });
    expect(signature?.label).toMatch(/^int\.add\(/);
    expect(signature?.parameters).toHaveLength(2);
    expect(await service.signature(queryAt('let a = 1\na|@'))).toBeNull();
    expect(await service.signature(queryAt('import gleam/int\nint.add(1, 2)|@'))).toBeNull();
  });
});

describe('the definition of a name in a Gleam tab', () => {
  /** The line it starts on: of the source it is in, or of the tab. */
  const lineOf = (definition: EditorDefinition | null, tab: string): string | undefined => definition ? (definition.source?.text ?? tab).split('\n')[definition.range.start.line] : undefined;

  it("should be on the tab's own line for a name of the tab", async () => {
    const service = serviceIn(newProfile());
    const code = 'let users = [User("Ann")]\npub type User {\n  User(name: String)\n}\nfn first(all) {\n  let assert [one, ..] = all\n  one\n}\nfirst(users).name';
    const definitionAt = async (marked: string): Promise<[string | undefined, boolean]> => {
      const definition = await service.definition(queryAt(marked));
      return [lineOf(definition, code), definition?.source === undefined];
    };

    expect(await definitionAt(code.replace('first(users)', 'fi|@rst(users)'))).toEqual(['fn first(all) {', true]);
    expect(await definitionAt(code.replace('first(users)', 'first(us|@ers)'))).toEqual(['let users = [User("Ann")]', true]);
    expect(await definitionAt(code.replace('[User(', '[Us|@er('))).toEqual(['  User(name: String)', true]);
    expect(await definitionAt(code.replace(').name', ').na|@me'))).toEqual(['  User(name: String)', true]);
    expect(await definitionAt(code.replace('  one\n', '  on|@e\n'))).toEqual(['  let assert [one, ..] = all', true]);
  });

  it('should be in the source of its module for a name of the stdlib', async () => {
    const service = serviceIn(newProfile());

    const map = await service.definition(queryAt('import gleam/list\nlist.m|@ap([1], fn(x) { x })'));
    expect(map?.source).toMatchObject({ package: 'gleam_stdlib', version: '1.3.2', module: 'gleam/list' });
    expect(lineOf(map, '')).toMatch(/^pub fn map\(/);

    const module = await service.definition(queryAt('import gleam/li|@st\nlist.map([1], fn(x) { x })'));
    expect(module).toMatchObject({ source: { module: 'gleam/list' }, range: { start: { line: 0, character: 0 } } });

    const spawn = await service.definition({ ...queryAt('import gleam/erlang/process\nprocess.spa|@wn(fn() { 1 })'), target: 'erlang' });
    expect(spawn?.source).toMatchObject({ package: 'gleam_erlang', module: 'gleam/erlang/process' });
  });

  it('should be in the source of an installed package, taken from a folder too', async () => {
    const profile = newProfile();
    writeStore(profile);

    const definition = await serviceIn(profile).definition(queryAt('import points\npoints.maybe|@_double(1)'));

    expect(definition?.source).toMatchObject({ package: 'points', module: 'points' });
    expect(lineOf(definition, '')).toBe('pub fn maybe_double(x: Int) -> Option(Int)');
  });

  it('should be found from the source of a package taken from a folder', async () => {
    const profile = newProfile();
    writeStore(profile);
    const service = serviceIn(profile);
    const text = (await service.definition(queryAt('import points\npoints.ori|@gin()')))?.source?.text ?? '';

    const point = await service.definition({ ...queryAt(text.replace('origin() -> Point', 'origin() -> Po|@int')), isPackageSource: true });

    expect(lineOf(point, text)).toBe('pub type Point {');
  });

  it('should be nowhere when the source is gone', async () => {
    const profile = newProfile();
    writeStore(profile);
    const service = serviceIn(profile);
    const query = queryAt('import points\npoints.ori|@gin()');
    expect(await service.definition(query)).not.toBeNull();

    rmSync(path.join(profile, 'fixtures', 'points', 'src', 'points.gleam'));

    expect(await service.definition(query)).toBeNull();
  });

  it('should be nowhere for a name of the language, a string and an empty line', async () => {
    const service = serviceIn(newProfile());

    for (const marked of ['let a: In|@t = 1\na', '"te|@xt"', 'let a = 1\n|@\n']) expect(await service.definition(queryAt(marked))).toBeNull();
  });

  it('should be found from the source of a package too, with the types there', async () => {
    const service = serviceIn(newProfile());
    const list = (await service.definition(queryAt('import gleam/list\nlist.m|@ap([1], fn(x) { x })')))?.source;
    const text = list?.text ?? '';
    const at = (name: string, line: string): EditorQuery => ({ ...queryAt(text.replace(line, line.replace(name, `${name.slice(0, 1)}|@${name.slice(1)}`))), isPackageSource: true });

    const loop = await service.definition(at('map_loop', '  map_loop(list, fun, [])'));
    expect(loop?.source).toBeUndefined();
    expect(lineOf(loop, text)).toMatch(/^fn map_loop\(/);
    expect((await service.hover(at('map_loop', '  map_loop(list, fun, [])')))?.text).toContain('fn(List(a), fn(a) -> b, List(b)) -> List(b)');

    const order = await service.definition(at('order', 'import gleam/order'));
    expect(order?.source).toMatchObject({ package: 'gleam_stdlib', module: 'gleam/order' });
  });
});

describe('a function that is there on one target only', () => {
  it('should have its own type on that target', async () => {
    const profile = newProfile();
    writeStore(profile);
    const service = serviceIn(profile);

    const onJavaScript = await service.hover(queryAt('import points\npoints.maybe|@_double(1)'));
    const onBeam = await service.hover({ ...queryAt('@external(erlang, "a", "a")\nfn beam_only(a: Int) -> Int\n\nbeam|@_only(1)'), target: 'erlang' });

    expect(onJavaScript?.text).toContain('fn(Int) -> option.Option(Int)');
    expect(onBeam?.text).toContain('fn(Int) -> Int');
    expect(logged).toEqual([]);
  });
});

describe('the packages the language server knows', () => {
  it('should offer the modules of an installed package, and follow a change of the packages', async () => {
    const profile = newProfile();
    const service = serviceIn(profile);
    expect(labels(await complete(service, 'import |@'))).not.toContain('points');

    writeStore(profile);
    await service.packagesChanged();

    expect(labels(await complete(service, 'import |@'))).toContain('points');
    expect(labels(await complete(service, 'import points\npoints.|@'))).toContain('points.maybe_double');
    expect(logged).toEqual([]);
  });

  it('should go on with the stdlib alone, and say why, when the packages are broken', async () => {
    const profile = newProfile();
    writeStore(profile);
    rmSync(path.join(profile, 'fixtures', 'points'), { recursive: true });

    const completions = await complete(serviceIn(profile), 'import gleam/list\nlist.|@');

    expect(labels(completions)).toContain('list.map');
    expect(logged).toEqual([expect.stringContaining('points')]);
  });
});

describe('the language server process', () => {
  it('should start again after it was stopped', async () => {
    const service = serviceIn(newProfile());
    expect(labels(await complete(service, 'import gleam/int\nint.|@'))).toContain('int.add');

    await service.stop();

    expect(labels(await complete(service, 'import gleam/int\nint.|@'))).toContain('int.add');
  });

  // Windows has no ps to find the process with.
  it.skipIf(process.platform === 'win32')('should start again after it died, and say that it did', async () => {
    const service = serviceIn(newProfile());
    await complete(service, 'import gleam/int\nint.|@');
    const children = execFileSync('ps', ['-axo', 'pid=,ppid=,command='], { encoding: 'utf8' }).split('\n').map((line) => line.trim().split(/\s+/));
    const server = children.find(([, parent, ...command]) => parent === String(process.pid) && command.at(-1) === 'lsp');
    process.kill(Number(server?.[0]), 'SIGKILL');

    await expect.poll(() => logged).toEqual([expect.stringContaining('ended (SIGKILL)')]);
    expect(labels(await complete(service, 'import gleam/int\nint.|@'))).toContain('int.add');
  });

  it('should answer nothing and stop trying when it cannot start', async () => {
    const profile = newProfile();
    const service = serviceIn(profile, path.join(profile, 'no-gleam-here'));

    expect(await complete(service, 'import gleam/int\nint.|@')).toEqual([]);
    expect(await complete(service, 'import gleam/int\nint.|@')).toEqual([]);

    expect(logged).toHaveLength(1);
    expect(existsSync(path.join(profile, 'gleam-packages'))).toBe(false);
  });
});
