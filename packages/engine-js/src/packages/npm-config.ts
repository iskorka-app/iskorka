import Config from '@npmcli/config';
import npmDefinitions from '@npmcli/config/lib/definitions/index.js';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';

import type { RegistryOptions } from './package-store.ts';

const { definitions, flatten, nerfDarts, shorthands } = npmDefinitions;
/** What npm leaves of `${NAME}` when NAME is not set. */
const UNSET_VARIABLE = /(?<!\\)\$\{([^${}?]+)\}/;

export class NpmrcVariableError extends Error {
  readonly code = 'ENPMRCVAR';

  constructor(setting: string, variable: string) {
    super(`.npmrc uses \${${variable}} in ${setting}, which is not set. Add ${variable} in Environment variables.`);
    this.name = 'NpmrcVariableError';
  }
}

// npm settings for the installer, read the way npm
// reads them: the package store's own .npmrc, the user's ~/.npmrc (or the
// file npm_config_userconfig names), npm_config_* variables, with ${VAR} in
// values. Registry, scoped registries, tokens and proxy come along. Read
// before each request, so an edited .npmrc applies without a restart. An app
// started from the Dock sees no shell variables: ${NPM_TOKEN} is usually set
// in the app's own environment variables, which the caller passes in `env`.

export async function loadNpmConfig(storeDirectory: string, env: NodeJS.ProcessEnv = process.env): Promise<RegistryOptions> {
  // npm finds the project (and its .npmrc) by walking up to a package.json.
  await mkdir(storeDirectory, { recursive: true });
  await writeFile(path.join(storeDirectory, 'package.json'), '{}\n', { flag: 'wx' }).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'EEXIST') throw error;
  });
  const config = new Config({
    definitions,
    shorthands,
    flatten,
    nerfDarts,
    npmPath: storeDirectory,
    env,
    argv: [process.execPath, 'npm'],
    cwd: storeDirectory,
    excludeNpmCwd: true,
    warn: false,
  });
  await config.load();
  // npm would send `${NPM_TOKEN}` itself as the token and get a 401 back.
  for (const [setting, value] of Object.entries(config.flat)) {
    const unset = typeof value === 'string' ? UNSET_VARIABLE.exec(value) : null;
    if (unset?.[1]) throw new NpmrcVariableError(setting, unset[1]);
  }
  return config.flat;
}
