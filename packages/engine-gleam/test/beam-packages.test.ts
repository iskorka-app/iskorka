import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { beamPackages } from '../src/beam-packages.ts';
import { hostGleamPath } from '../src/native-gleam.ts';
import { loadScriptParser } from '../src/script-parser.ts';
import type { ScriptParser } from '../src/script-parser.ts';
import { writeStdlibPackage } from './helpers/stdlib-package.ts';

// What a Gleam tab on the BEAM gets of the installed packages: their ebin
// folders for the VM's code path and their records' labels, with a key that
// changes with the set.

const FIXTURES = fileURLToPath(new URL('fixtures/packages/', import.meta.url));
const work = mkdtempSync(path.join(os.tmpdir(), 'iskorka-gleam-beam-packages-'));
let store: string;
let parser: ScriptParser;

beforeAll(async () => {
  cpSync(path.join(FIXTURES, 'points'), path.join(work, 'points'), { recursive: true });
  writeStdlibPackage(path.join(work, 'gleam_stdlib'));
  store = path.join(work, 'store');
  mkdirSync(path.join(store, 'src'), { recursive: true });
  writeFileSync(path.join(store, 'gleam.toml'), 'name = "store"\nversion = "1.0.0"\n\n[dependencies]\npoints = { path = "../points" }\ngleam_stdlib = { path = "../gleam_stdlib" }\n');
  execFileSync(hostGleamPath(), ['build', '--target', 'erlang'], { cwd: store, stdio: 'pipe' });
  parser = await loadScriptParser();
}, 60_000);

afterAll(() => rmSync(work, { recursive: true, force: true }));

describe('packages of a Gleam tab on the BEAM', () => {
  it("should give the packages' ebin folders, not the vendored stdlib's, and their records' labels", () => {
    const packages = beamPackages(store, parser);

    expect(packages.codePaths).toEqual([path.join(store, 'build', 'dev', 'erlang', 'points', 'ebin')]);
    expect(existsSync(path.join(packages.codePaths[0] ?? '', 'points.beam'))).toBe(true);
    expect(packages.labels['point/3']).toEqual([{ module: 'points', variant: 'Point', labels: ['x', 'y'] }]);
  });

  it('should key the set by what is installed, and have none before a build', () => {
    expect(beamPackages(store, parser).key).toBe(beamPackages(store, parser).key);
    expect(beamPackages(path.join(work, 'nothing'), parser)).toEqual({ key: '', codePaths: [], labels: {} });
  });
});
