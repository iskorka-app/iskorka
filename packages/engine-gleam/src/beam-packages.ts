import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';

import { builtPackages } from './built-packages.ts';
import type { BuiltPackage } from './built-packages.ts';
import { withModuleLabels } from './record-labels.ts';
import type { LabelTable } from './record-labels.ts';
import type { ScriptParser } from './script-parser.ts';

// The installed Hex packages, as a Gleam tab on the BEAM takes them: the
// ebin folders the native gleam built, which the runner adds to the VM's
// code path, and the labels of the packages' records, for values. The key
// changes with the set: another set needs a fresh VM, as modules it loaded
// stay loaded.

export interface BeamPackages {
  key: string;
  codePaths: string[];
  labels: LabelTable;
}

const gleamModules = (sources: string): string[] =>
  existsSync(sources)
    ? readdirSync(sources, { recursive: true, withFileTypes: true })
        .filter((entry) => entry.isFile() && entry.name.endsWith('.gleam'))
        .map((entry) => path.relative(sources, path.join(entry.parentPath, entry.name)).split(path.sep).join('/'))
        .sort()
    : [];

/** The packages of the store at `root` built for Erlang, but the vendored ones; none before a build. */
export function beamPackages(root: string, parser: ScriptParser): BeamPackages {
  return watchBeamPackages(root, parser)();
}

/**
 * The same, as a function to call before each run: the labels, which take
 * parsing every module of every package, are made again only when the set
 * changed.
 */
export function watchBeamPackages(root: string, parser: ScriptParser): () => BeamPackages {
  let last: BeamPackages = { key: '', codePaths: [], labels: {} };
  return () => {
    const packages = builtPackages(root, 'erlang');
    if (packages.length === 0) return { key: '', codePaths: [], labels: {} };
    const codePaths = packages.map((built) => path.join(path.dirname(built.cache), 'ebin'));
    const key = `${readFileSync(path.join(root, 'manifest.toml'), 'utf8')}\n${codePaths.join('\n')}`;
    if (key !== last.key) last = { key, codePaths, labels: labelsOf(packages, parser) };
    return last;
  };
}

function labelsOf(packages: BuiltPackage[], parser: ScriptParser): LabelTable {
  let labels: LabelTable = {};
  for (const built of packages) {
    for (const file of gleamModules(built.sources)) {
      const parsed = parser.parse(readFileSync(path.join(built.sources, file), 'utf8'));
      // A module the tab's parser cannot read leaves its records written by position.
      if (parsed.ok) labels = withModuleLabels(labels, file.replace(/\.gleam$/, ''), parsed.items);
    }
  }
  return labels;
}
