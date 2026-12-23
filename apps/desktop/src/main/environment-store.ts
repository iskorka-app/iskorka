import { existsSync, renameSync } from 'node:fs';
import path from 'node:path';

import { MAX_VARIABLES, MAX_VARIABLE_VALUE_LENGTH, VARIABLE_NAME_PATTERN } from '../shared/environment.ts';
import type { EnvironmentStatus } from '../shared/environment.ts';
import { readJsonOrSetAside, writeJsonAtomically } from './json-file.ts';

const ENVIRONMENT_FILE = 'environment.json';

/** Encryption of the stored values; safeStorage in the app (main/secrets.ts), a fake in tests. */
export interface Secrets {
  encrypt: (text: string) => Promise<Buffer>;
  decrypt: (data: Buffer) => Promise<string>;
  /** True when values would be stored with a fixed key (Linux without a keyring). */
  keyringMissing: () => boolean;
}

export class InvalidVariableError extends Error {
  constructor(reason: string) {
    super(`invalid environment variable: ${reason}`);
    this.name = 'InvalidVariableError';
  }
}

/** environment.json: one encrypted blob (names included), or only the choice not to save. */
interface StoredEnvironment {
  encrypted?: string;
  keepInMemory?: boolean;
}

function parseStoredEnvironment(value: unknown): StoredEnvironment {
  if (typeof value !== 'object' || value === null) throw new InvalidVariableError('environment file is not an object');
  const { encrypted, keepInMemory } = value as Record<string, unknown>;
  if (encrypted !== undefined && typeof encrypted !== 'string') throw new InvalidVariableError('encrypted values are not a string');
  if (keepInMemory !== undefined && typeof keepInMemory !== 'boolean') throw new InvalidVariableError('keepInMemory is not a boolean');
  return { ...(encrypted === undefined ? {} : { encrypted }), ...(keepInMemory ? { keepInMemory } : {}) };
}

function checkVariable(name: unknown, value: unknown): asserts name is string {
  if (typeof name !== 'string' || !VARIABLE_NAME_PATTERN.test(name)) throw new InvalidVariableError(`bad name ${String(name)}`);
  if (typeof value !== 'string' || value.length > MAX_VARIABLE_VALUE_LENGTH) throw new InvalidVariableError(`bad value of ${name}`);
}

function parseVariables(json: string): Map<string, string> {
  const value: unknown = JSON.parse(json);
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new InvalidVariableError('variables are not an object');
  const entries = Object.entries(value as Record<string, unknown>);
  if (entries.length > MAX_VARIABLES) throw new InvalidVariableError('too many variables');
  for (const [name, variable] of entries) checkVariable(name, variable);
  return new Map(entries as Array<[string, string]>);
}

// The app's global environment variables. Values live in main;
// on disk they are one blob encrypted with safeStorage, so neither names nor
// values show in plain text. A file that cannot be decrypted (keyring reset)
// is kept aside, not overwritten.
export class EnvironmentStore {
  private readonly file: string;
  private readonly secrets: Secrets;
  private values = new Map<string, string>();
  private keepInMemory = false;
  private keptAside: string | undefined;
  private loading: Promise<void> | undefined;

  constructor(root: string, secrets: Secrets) {
    this.file = path.join(root, ENVIRONMENT_FILE);
    this.secrets = secrets;
  }

  /** Reads the file once; later calls wait for the same load. One that failed is forgotten, so the next call reads again. */
  load(): Promise<void> {
    this.loading ??= this.read().catch((error: unknown) => {
      this.loading = undefined;
      throw error;
    });
    return this.loading;
  }

  private async read(): Promise<void> {
    const stored = readJsonOrSetAside(this.file, parseStoredEnvironment);
    this.keepInMemory = stored?.keepInMemory === true;
    if (!stored?.encrypted || this.keepInMemory) return;
    try {
      this.values = parseVariables(await this.secrets.decrypt(Buffer.from(stored.encrypted, 'base64')));
    } catch (error) {
      console.error('environment variables cannot be decrypted; starting without them', error);
      if (existsSync(this.file)) {
        this.keptAside = `${path.basename(this.file)}.broken-${Date.now()}`;
        renameSync(this.file, path.join(path.dirname(this.file), this.keptAside));
      }
    }
  }

  status(): EnvironmentStatus {
    return {
      names: [...this.values.keys()].sort(),
      keyringMissing: this.secrets.keyringMissing(),
      keepInMemory: this.keepInMemory,
      ...(this.keptAside === undefined ? {} : { keptAside: this.keptAside }),
    };
  }

  variables(): Record<string, string> {
    return Object.fromEntries(this.values);
  }

  reveal(name: string): string | undefined {
    return this.values.get(name);
  }

  async set(name: unknown, value: unknown): Promise<void> {
    checkVariable(name, value);
    if (!this.values.has(name) && this.values.size >= MAX_VARIABLES) throw new InvalidVariableError('too many variables');
    this.values.set(name, value as string);
    await this.save();
  }

  async remove(name: string): Promise<void> {
    this.values.delete(name);
    await this.save();
  }

  async setKeepInMemory(keepInMemory: boolean): Promise<void> {
    this.keepInMemory = keepInMemory;
    await this.save();
  }

  private async save(): Promise<void> {
    if (this.keepInMemory) {
      writeJsonAtomically(this.file, { keepInMemory: true } satisfies StoredEnvironment);
      return;
    }
    const encrypted = await this.secrets.encrypt(JSON.stringify(this.variables()));
    writeJsonAtomically(this.file, { encrypted: encrypted.toString('base64') } satisfies StoredEnvironment);
  }
}
