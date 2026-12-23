import { chmodSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { EnvironmentStore, InvalidVariableError } from '../src/main/environment-store.ts';
import type { Secrets } from '../src/main/environment-store.ts';

let root: string | undefined;

function newRoot(): string {
  root = mkdtempSync(path.join(os.tmpdir(), 'iskorka-environment-'));
  return root;
}

afterEach(() => {
  if (root) rmSync(root, { recursive: true, force: true });
  root = undefined;
});

/** Stands in for safeStorage: reversible, and the plain text does not appear in the output. */
const fakeSecrets = (keyringMissing = false): Secrets => ({
  encrypt: async (text) => Buffer.from(text, 'utf8').reverse(),
  decrypt: async (data) => Buffer.from(data).reverse().toString('utf8'),
  keyringMissing: () => keyringMissing,
});

const fileText = () => readFileSync(path.join(root as string, 'environment.json'), 'utf8');

describe('EnvironmentStore', () => {
  it('should keep variables across restarts without writing their values in plain text', async () => {
    const store = new EnvironmentStore(newRoot(), fakeSecrets());
    await store.load();
    await store.set('API_TOKEN', 'secret-value');
    expect(fileText()).not.toContain('secret-value');
    expect(fileText()).not.toContain('API_TOKEN');

    const restarted = new EnvironmentStore(root as string, fakeSecrets());
    await restarted.load();
    expect(restarted.variables()).toEqual({ API_TOKEN: 'secret-value' });
    expect(restarted.status()).toEqual({ names: ['API_TOKEN'], keyringMissing: false, keepInMemory: false });
  });

  it('should forget a removed variable', async () => {
    const store = new EnvironmentStore(newRoot(), fakeSecrets());
    await store.load();
    await store.set('A', '1');
    await store.set('B', '2');
    await store.remove('A');
    const restarted = new EnvironmentStore(root as string, fakeSecrets());
    await restarted.load();
    expect(restarted.variables()).toEqual({ B: '2' });
  });

  it('should keep values only in memory when asked, and remember that choice', async () => {
    const store = new EnvironmentStore(newRoot(), fakeSecrets(true));
    await store.load();
    await store.set('A', '1');
    await store.setKeepInMemory(true);
    expect(store.variables()).toEqual({ A: '1' });
    expect(fileText()).not.toContain('encrypted');

    const restarted = new EnvironmentStore(root as string, fakeSecrets(true));
    await restarted.load();
    expect(restarted.status()).toEqual({ names: [], keyringMissing: true, keepInMemory: true });
  });

  it('should reject a name that is not a variable name', async () => {
    const store = new EnvironmentStore(newRoot(), fakeSecrets());
    await store.load();
    await expect(store.set('NOT A NAME', 'x')).rejects.toThrow(InvalidVariableError);
  });

  it('should start empty and keep a file it cannot read aside', async () => {
    newRoot();
    writeFileSync(path.join(root as string, 'environment.json'), JSON.stringify({ encrypted: Buffer.from('not json').reverse().toString('base64') }));
    const store = new EnvironmentStore(root as string, fakeSecrets());
    await store.load();
    expect(store.variables()).toEqual({});
    expect(readdirSync(root as string).some((name) => name.startsWith('environment.json.broken-'))).toBe(true);
  });

  it('should name the file it kept aside when the saved variables cannot be decrypted', async () => {
    newRoot();
    writeFileSync(path.join(root as string, 'environment.json'), JSON.stringify({ encrypted: Buffer.from('sealed with another key').toString('base64') }));
    const undecryptable: Secrets = { ...fakeSecrets(), decrypt: async () => Promise.reject(new Error('Error while decrypting the ciphertext provided')) };
    const store = new EnvironmentStore(root as string, undecryptable);
    await store.load();
    const keptAside = readdirSync(root as string).find((name) => name.startsWith('environment.json.broken-'));
    expect(keptAside).toBeDefined();
    expect(store.status()).toEqual({ names: [], keyringMissing: false, keepInMemory: false, keptAside });

    await store.set('API_URL', 'http://localhost');
    expect(store.status().keptAside).toBe(keptAside);
  });

  // chmod does not lock a folder on Windows.
  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('should read the file again after a load that failed', async () => {
    const store = new EnvironmentStore(newRoot(), fakeSecrets());
    await store.load();
    await store.set('A', '1');

    // The values cannot be decrypted, and the file cannot be moved aside either.
    let locked = true;
    const secrets: Secrets = { ...fakeSecrets(), decrypt: (data) => (locked ? Promise.reject(new Error('the keychain is locked')) : fakeSecrets().decrypt(data)) };
    const restarted = new EnvironmentStore(root as string, secrets);
    chmodSync(root as string, 0o500);
    try {
      await expect(restarted.load()).rejects.toThrow('EACCES');
    } finally {
      chmodSync(root as string, 0o700);
    }
    locked = false;
    await restarted.load();
    expect(restarted.variables()).toEqual({ A: '1' });
  });
});
