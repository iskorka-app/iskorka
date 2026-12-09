import { readFileSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

import type { Plugin } from 'vite';

// Type packages the editor's TypeScript worker sees for tab code, bundled
// from this app's own node_modules. Two chunks the renderer loads on demand:
// Node's API after the first paint, React's only once a draft has JSX — in
// the TypeScript worker it costs about 50 MiB, Node's 7.

const VIRTUAL_PREFIX = 'virtual:editor-types/';
const RESOLVED_PREFIX = `\0${VIRTUAL_PREFIX}`;
// Folders like ts5.6/ hold typings for older TypeScript versions; Monaco's is newer.
const OLD_TYPESCRIPT_FOLDER = /^ts\d/;

function packageDirectory(name: string, from: string): string {
  return path.dirname(createRequire(from).resolve(`${name}/package.json`));
}

function declarationFiles(directory: string, relative = ''): string[] {
  return readdirSync(path.join(directory, relative), { withFileTypes: true }).flatMap((entry) => {
    const child = path.posix.join(relative, entry.name);
    if (entry.isDirectory()) return OLD_TYPESCRIPT_FOLDER.test(entry.name) ? [] : declarationFiles(directory, child);
    return entry.name.endsWith('.d.ts') ? [child] : [];
  });
}

function packagesOf(set: string): Array<[string, string]> {
  const here = path.join(import.meta.dirname, 'editor-types.ts');
  if (set === 'node') return [['@types/node', packageDirectory('@types/node', here)]];
  if (set === 'react') {
    const reactTypes = packageDirectory('@types/react', here);
    // @types/react imports csstype, a dependency of its own.
    return [
      ['@types/react', reactTypes],
      ['csstype', packageDirectory('csstype', path.join(reactTypes, 'package.json'))],
    ];
  }
  throw new Error(`unknown editor typings ${set}`);
}

/** Folders of the packages whose typings the renderer bundles: their licenses go into the app's notices. */
export function editorTypePackages(): string[] {
  return ['node', 'react'].flatMap((set) => packagesOf(set).map(([, directory]) => directory));
}

/**
 * `virtual:editor-types/node` and `virtual:editor-types/react`: a default
 * export mapping `file:///node_modules/<package>/<file>` to its text.
 */
export function editorTypes(): Plugin {
  return {
    name: 'iskorka-editor-types',
    resolveId: (id) => (id.startsWith(VIRTUAL_PREFIX) ? `\0${id}` : undefined),
    load(id) {
      if (!id.startsWith(RESOLVED_PREFIX)) return undefined;
      const packages = packagesOf(id.slice(RESOLVED_PREFIX.length));
      const files: Record<string, string> = {};
      for (const [name, directory] of packages) {
        for (const file of declarationFiles(directory)) {
          files[`file:///node_modules/${name}/${file}`] = readFileSync(path.join(directory, file), 'utf8');
        }
        files[`file:///node_modules/${name}/package.json`] = readFileSync(path.join(directory, 'package.json'), 'utf8');
      }
      return `export default ${JSON.stringify(files)};`;
    },
  };
}
