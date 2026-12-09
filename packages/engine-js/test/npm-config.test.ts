import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { loadNpmConfig } from '../src/packages/npm-config.ts';

let root: string | undefined;

afterEach(() => {
  if (root) rmSync(root, { recursive: true, force: true });
  root = undefined;
});

/** A store with its .npmrc, a user .npmrc, and the environment npm would see: nothing of the real user's. */
function setUp(storeNpmrc: string, userNpmrc = ''): { store: string; env: NodeJS.ProcessEnv } {
  root = mkdtempSync(path.join(os.tmpdir(), 'iskorka-npmrc-'));
  const store = path.join(root, 'package-store');
  mkdirSync(store);
  writeFileSync(path.join(store, '.npmrc'), storeNpmrc);
  const userConfig = path.join(root, 'user.npmrc');
  writeFileSync(userConfig, userNpmrc);
  return { store, env: { HOME: root, npm_config_userconfig: userConfig } };
}

describe('loadNpmConfig', () => {
  it("should read the registry, a scoped registry and a token from the store's .npmrc, with ${VAR}", async () => {
    const { store, env } = setUp('registry=https://npm.example.com/\n@acme:registry=https://acme.example.com/\n//acme.example.com/:_authToken=${ACME_TOKEN}\n');
    const config = await loadNpmConfig(store, { ...env, ACME_TOKEN: 'secret-token' });
    expect(config).toMatchObject({
      registry: 'https://npm.example.com/',
      '@acme:registry': 'https://acme.example.com/',
      '//acme.example.com/:_authToken': 'secret-token',
    });
  });

  it("should take the user's .npmrc where the store's says nothing, and the store's over it", async () => {
    const { store, env } = setUp('registry=https://store.example.com/\n', 'registry=https://user.example.com/\nhttps-proxy=http://proxy.example.com:3128/\n');
    expect(await loadNpmConfig(store, env)).toMatchObject({ registry: 'https://store.example.com/', httpsProxy: 'http://proxy.example.com:3128/' });
  });

  it('should fail with the name of a variable the .npmrc needs and the environment lacks', async () => {
    const { store, env } = setUp('//acme.example.com/:_authToken=${MISSING_TOKEN}\n');
    await expect(loadNpmConfig(store, env)).rejects.toMatchObject({
      code: 'ENPMRCVAR',
      message: '.npmrc uses ${MISSING_TOKEN} in //acme.example.com/:_authToken, which is not set. Add MISSING_TOKEN in Environment variables.',
    });
  });
});
