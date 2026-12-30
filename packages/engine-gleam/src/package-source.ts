import { readFile, realpath } from 'node:fs/promises';
import path from 'node:path';

// The source of a package's module, from the file the language server names.

/** A module of a package. */
export interface EditorSource {
  package: string;
  version?: string;
  /** `gleam/list` */
  module: string;
  text: string;
}

const PROJECT_FILE = 'gleam.toml';
const SOURCE_EXTENSION = '.gleam';

/** Whether two paths lead to one file: the server resolves links and writes a Windows drive its own way. */
export async function isSameFile(first: string, second: string): Promise<boolean> {
  if (first === second) return true;
  try {
    const [one, other] = await Promise.all([realpath(first), realpath(second)]);
    return path.relative(one, other) === '';
  } catch {
    return false;
  }
}

/** A text value from the head of a gleam.toml, before its tables. */
function projectValue(toml: string, key: string): string | undefined {
  const [head = ''] = toml.split(/^\s*\[/m);
  return new RegExp(`^\\s*${key}\\s*=\\s*"([^"]*)"`, 'm').exec(head)?.[1];
}

/** The module in `file`, which is in the `src` of its package; undefined for any other file. */
export async function readPackageSource(file: string): Promise<EditorSource | undefined> {
  if (path.extname(file) !== SOURCE_EXTENSION) return undefined;
  const parts = file.split(path.sep);
  // The innermost `src` beside a gleam.toml: a module's own folders may be called src too, and so may one above the package.
  for (let index = parts.lastIndexOf('src'); index > 0; index = parts.lastIndexOf('src', index - 1)) {
    const toml = await readFile(path.join(parts.slice(0, index).join(path.sep), PROJECT_FILE), 'utf8').catch(() => undefined);
    const name = toml === undefined ? undefined : projectValue(toml, 'name');
    if (toml === undefined || name === undefined) continue;
    const version = projectValue(toml, 'version');
    const module = parts.slice(index + 1).join('/').slice(0, -SOURCE_EXTENSION.length);
    return { package: name, module, text: await readFile(file, 'utf8'), ...(version === undefined ? {} : { version }) };
  }
  return undefined;
}
