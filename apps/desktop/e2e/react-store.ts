import { cpSync, realpathSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

const packageDirectory = (name: string, from = import.meta.url): string =>
  realpathSync(path.dirname(createRequire(from).resolve(`${name}/package.json`)));

/** Puts this app's own React into a profile's package store, as if installed from the Packages panel. */
export function installReact(profile: string): void {
  const store = path.join(profile, 'package-store', 'node_modules');
  const reactDom = packageDirectory('react-dom');
  const packages: Array<[string, string]> = [
    ['react', packageDirectory('react')],
    ['react-dom', reactDom],
    ['scheduler', packageDirectory('scheduler', path.join(reactDom, 'package.json'))],
  ];
  for (const [name, folder] of packages) cpSync(folder, path.join(store, name), { recursive: true, dereference: true });
}
