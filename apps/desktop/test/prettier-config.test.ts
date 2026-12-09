import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { readPrettierConfig } from '../src/main/prettier-config.ts';

let root: string | undefined;

/** A project folder with a package that leaves a marker file when anything imports it. */
function newProject(): { project: string; marker: string } {
  root = mkdtempSync(path.join(os.tmpdir(), 'iskorka-prettier-'));
  const project = path.join(root, 'project');
  const marker = path.join(root, 'ran');
  const shared = path.join(project, 'node_modules', 'shared-config');
  mkdirSync(shared, { recursive: true });
  const leaveMarker = `require('node:fs').writeFileSync(${JSON.stringify(marker)}, 'ran');\nmodule.exports = { semi: false };\n`;
  writeFileSync(path.join(shared, 'package.json'), JSON.stringify({ name: 'shared-config', main: 'index.js' }));
  writeFileSync(path.join(shared, 'index.js'), leaveMarker);
  return { project, marker };
}

const write = (file: string, text: string): void => {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, text);
};

afterEach(() => {
  if (root) rmSync(root, { recursive: true, force: true });
  root = undefined;
});

describe('readPrettierConfig', () => {
  it('should find nothing when no folder above the code has a config', async () => {
    const { project } = newProject();
    expect(await readPrettierConfig(path.join(project, 'main.ts'))).toEqual({ kind: 'none' });
  });

  it('should read a YAML .prettierrc from a folder above the code', async () => {
    const { project } = newProject();
    write(path.join(project, '.prettierrc'), '# house style\nsemi: false\nsingleQuote: true\n');
    const config = await readPrettierConfig(path.join(project, 'src', 'deep', 'main.ts'));
    expect(config).toEqual({ kind: 'file', file: path.join(project, '.prettierrc'), options: { semi: false, singleQuote: true } });
  });

  it('should apply overrides for the file name and leave out plugins and the parser', async () => {
    const { project } = newProject();
    const rules = { printWidth: 100, parser: 'flow', plugins: ['prettier-plugin-x'], overrides: [{ files: '*.tsx', options: { tabWidth: 4 } }] };
    write(path.join(project, '.prettierrc.json'), JSON.stringify(rules));
    expect(await readPrettierConfig(path.join(project, 'view.tsx'))).toMatchObject({ kind: 'file', options: { printWidth: 100, tabWidth: 4 } });
    const plain = await readPrettierConfig(path.join(project, 'main.ts'));
    expect(plain).toEqual({ kind: 'file', file: path.join(project, '.prettierrc.json'), options: { printWidth: 100 } });
  });

  it('should read the prettier field of package.json', async () => {
    const { project } = newProject();
    write(path.join(project, 'package.json'), JSON.stringify({ name: 'app', prettier: { trailingComma: 'none' } }));
    expect(await readPrettierConfig(path.join(project, 'main.js'))).toMatchObject({ kind: 'file', options: { trailingComma: 'none' } });
  });

  it('should not run a JavaScript config', async () => {
    const { project, marker } = newProject();
    write(path.join(project, 'prettier.config.js'), `require('shared-config');\nmodule.exports = {};\n`);
    const config = await readPrettierConfig(path.join(project, 'main.ts'));
    expect(config).toMatchObject({ kind: 'unreadable', file: path.join(project, 'prettier.config.js') });
    expect(existsSync(marker)).toBe(false);
  });

  it('should not load a shared config named by .prettierrc or package.json', async () => {
    const { project, marker } = newProject();
    write(path.join(project, 'a', '.prettierrc'), '"shared-config"\n');
    write(path.join(project, 'b', '.prettierrc.json'), '"shared-config"');
    write(path.join(project, 'c', 'package.json'), JSON.stringify({ prettier: 'shared-config' }));
    for (const folder of ['a', 'b', 'c']) {
      expect(await readPrettierConfig(path.join(project, folder, 'main.ts'))).toMatchObject({ kind: 'unreadable' });
    }
    expect(existsSync(marker)).toBe(false);
  });

  it('should say why a broken config cannot be read', async () => {
    const { project } = newProject();
    write(path.join(project, '.prettierrc.json'), '{ "semi": ');
    const config = await readPrettierConfig(path.join(project, 'main.ts'));
    expect(config).toMatchObject({ kind: 'unreadable', reason: expect.stringContaining('.prettierrc.json cannot be read') });
  });
});
