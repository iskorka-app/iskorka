import { existsSync } from 'node:fs';
import { copyFile, cp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

import type { CompileTarget } from './compiler.ts';
import { vendoredPackageVersions } from './vendor.ts';
import type { VendorLayout, VendorManifest } from './vendor.ts';

// The Gleam project the language server reads: the packages of the package
// store, or the vendored libraries when nothing is installed. It is a copy,
// made anew for each server: the server needs a module on disk, which the
// store must not have, and it goes on with this copy while an install changes
// the store. All it needs is there, so it downloads nothing.

/** The module every tab is to the server; it has to exist as a file. */
export const EDITOR_MODULE_FILE = path.join('src', 'main.gleam');
const EMPTY_MODULE = 'pub fn main() {\n  Nil\n}\n';
/** A server that has just ended may hold its files a moment longer on Windows. */
const REMOVE_OPTIONS = { recursive: true, force: true, maxRetries: 20, retryDelay: 50 } as const;
/** The lock of a gleam that is installing: nothing to copy, and on Windows it cannot be read. */
const LOCK_FILE = 'gleam.lock';

/** The vendored packages: which modules are whose, and what each requires. */
const VENDORED: ReadonlyArray<{ name: string; owns: RegExp; requires: string[]; download: string; internal?: string }> = [
  { name: 'gleam_otp', owns: /^gleam\/otp\//, requires: ['gleam_erlang', 'gleam_stdlib'], download: 'gleam_otp', internal: 'gleam/otp/internal/*' },
  { name: 'gleam_erlang', owns: /^gleam\/erlang\//, requires: ['gleam_stdlib'], download: 'gleam_erlang' },
  { name: 'gleam_stdlib', owns: /./, requires: [], download: 'stdlib' },
];

async function emptyProject(folder: string): Promise<void> {
  await rm(folder, REMOVE_OPTIONS);
  await mkdir(path.join(folder, 'src'), { recursive: true });
  await writeFile(path.join(folder, EDITOR_MODULE_FILE), EMPTY_MODULE);
}

/** Whether the store at `packages` has resolved packages to copy. */
export const hasPackages = (packages: string): boolean => existsSync(path.join(packages, 'gleam.toml')) && existsSync(path.join(packages, 'manifest.toml'));

/** The line of gleam.toml that says what the project compiles for: Erlang, unless told. */
const targetLine = (target: CompileTarget): string => `target = "${target}"`;

/**
 * The project at `folder` with the packages of the store. The two folders must
 * be side by side: a package taken from a folder has its path from the store.
 */
export async function writeStoreProject(folder: string, packages: string, target: CompileTarget): Promise<void> {
  await emptyProject(folder);
  // First in the file, so it is not in a table.
  await writeFile(path.join(folder, 'gleam.toml'), `${targetLine(target)}\n${await readFile(path.join(packages, 'gleam.toml'), 'utf8')}`);
  await copyFile(path.join(packages, 'manifest.toml'), path.join(folder, 'manifest.toml'));
  const sources = path.join(packages, 'build', 'packages');
  if (existsSync(sources)) await cp(sources, path.join(folder, 'build', 'packages'), { recursive: true, filter: (file) => path.basename(file) !== LOCK_FILE });
}

/** The project at `folder` with the vendored libraries, as if `gleam` had downloaded them. */
export async function writeVendoredProject(folder: string, vendor: VendorLayout, target: CompileTarget): Promise<void> {
  await emptyProject(folder);
  const manifest: VendorManifest = JSON.parse(await readFile(vendor.manifest, 'utf8'));
  const versions = vendoredPackageVersions(manifest);
  const packages = path.join(folder, 'build', 'packages');
  const files = await readdir(vendor.erlangSources, { recursive: true });
  for (const file of files.filter((name) => name.endsWith('.gleam'))) {
    const module = file.split(path.sep).join('/');
    const owner = VENDORED.find(({ owns }) => owns.test(module));
    if (!owner) continue;
    const target = path.join(packages, owner.name, 'src', file);
    await mkdir(path.dirname(target), { recursive: true });
    await copyFile(path.join(vendor.erlangSources, file), target);
  }
  for (const { name, requires, internal } of VENDORED) {
    const toml = [`name = "${name}"`, `version = "${versions[name]}"`, ...(internal === undefined ? [] : [`internal_modules = ["${internal}"]`]), '', '[dependencies]', ...requires.map((required) => `${required} = ">= 0.1.0"`), ''];
    await writeFile(path.join(packages, name, 'gleam.toml'), toml.join('\n'));
  }
  const pins = VENDORED.map(({ name }) => `${name} = "${versions[name]}"`);
  await writeFile(path.join(packages, 'packages.toml'), ['[packages]', ...pins, ''].join('\n'));
  await writeFile(path.join(folder, 'gleam.toml'), ['name = "iskorka_editor"', 'version = "1.0.0"', targetLine(target), '', '[dependencies]', ...pins, ''].join('\n'));
  const locked = VENDORED.map(({ name, requires, download }) => {
    const checksum = manifest.downloads[download]?.sha256.toUpperCase();
    return `  { name = "${name}", version = "${versions[name]}", build_tools = ["gleam"], requirements = ${JSON.stringify(requires)}, otp_app = "${name}", source = "hex", outer_checksum = "${checksum}" },`;
  });
  const requirements = VENDORED.map(({ name }) => `${name} = { version = "${versions[name]}" }`);
  await writeFile(path.join(folder, 'manifest.toml'), ['packages = [', ...locked, ']', '', '[requirements]', ...requirements, ''].join('\n'));
}
