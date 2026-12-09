import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';

import type { PrettierConfig, PrettierOptionValue } from '../shared/formatting.ts';

// The Prettier config file for code at a path: the one
// Prettier itself would use, found from the code's folder upward. It is read
// as data. Prettier would run code to read some of them: a JavaScript or
// TypeScript config, or a config naming a shared config package. Main does not
// run code from the user's folders, so those are not read, and the user is told.

/** Formats whose options are data. `.prettierrc` itself is YAML or JSON. */
const YAML_CONFIGS = new Set(['.prettierrc', '.prettierrc.yaml', '.prettierrc.yml']);
const JSON_CONFIGS = new Set(['.prettierrc.json', '.prettierrc.json5']);
const TOML_CONFIG = '.prettierrc.toml';
const PACKAGE_JSON = 'package.json';

/** Far above any real config; a larger file is not read. */
const MAX_CONFIG_BYTES = 1_000_000;

/** Options that are not formatting options, or that the app sets itself. */
const DROPPED_OPTIONS = new Set(['plugins', 'parser', 'filepath', 'overrides']);

const isPlainObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

/** Skips whitespace and comments: `#` in YAML, `//` and block comments in JSON5. */
function firstContent(text: string, yaml: boolean): string {
  let rest = text.replace(/^﻿/, '');
  for (;;) {
    const trimmed = rest.trimStart();
    if (yaml && trimmed.startsWith('#')) rest = trimmed.slice(trimmed.indexOf('\n') + 1 || trimmed.length);
    else if (yaml && /^(---|%)/.test(trimmed)) rest = trimmed.slice(trimmed.indexOf('\n') + 1 || trimmed.length);
    else if (!yaml && trimmed.startsWith('//')) rest = trimmed.slice(trimmed.indexOf('\n') + 1 || trimmed.length);
    else if (!yaml && trimmed.startsWith('/*')) rest = trimmed.slice(trimmed.indexOf('*/') + 2 || trimmed.length);
    else return trimmed;
  }
}

// A YAML mapping starts with a key (`semi: false`, `"semi": false`) or a brace.
// A config that is a string instead names a shared config, which Prettier would import.
const YAML_KEY = /^(?:"[^"\n]*"|'[^'\n]*'|[^\s:#"'[{-][^:#\n]*):(?:\s|$)/;

function opensObject(text: string, yaml: boolean): boolean {
  const content = firstContent(text, yaml);
  return content.startsWith('{') || (yaml && YAML_KEY.test(content));
}

/** Null when Prettier reads the file without running code, else why the app does not read it. */
async function whyNotRead(file: string): Promise<string | null> {
  const name = path.basename(file);
  const isData = YAML_CONFIGS.has(name) || JSON_CONFIGS.has(name) || name === TOML_CONFIG || name === PACKAGE_JSON;
  if (!isData) return `${name} is code, and the app does not run code to format. Put the options in a .prettierrc instead.`;
  if (name === TOML_CONFIG) return null;
  if ((await stat(file)).size > MAX_CONFIG_BYTES) return `${name} is too large to be a config.`;
  const text = await readFile(file, 'utf8');
  if (name === PACKAGE_JSON) {
    const manifest: unknown = JSON.parse(text);
    const field = isPlainObject(manifest) ? manifest.prettier : undefined;
    return isPlainObject(field) ? null : 'The "prettier" field of package.json names a shared config, which the app does not load. Put the options themselves there.';
  }
  return opensObject(text, YAML_CONFIGS.has(name)) ? null : `${name} names a shared config, which the app does not load. Put the options themselves there.`;
}

const errorMessage = (error: unknown): string => (error instanceof Error ? error.message.split('\n')[0] ?? error.message : String(error));

/** The config for code at `codePath` (the file need not exist). */
export async function readPrettierConfig(codePath: string): Promise<PrettierConfig> {
  const prettier = await import('prettier');
  const file = await prettier.resolveConfigFile(codePath);
  if (!file) return { kind: 'none' };
  try {
    const reason = await whyNotRead(file);
    if (reason) return { kind: 'unreadable', file, reason };
    // useCache: false, so an edited config applies at the next format.
    const resolved = await prettier.resolveConfig(codePath, { config: file, editorconfig: false, useCache: false });
    const options: Record<string, PrettierOptionValue> = {};
    for (const [key, value] of Object.entries(resolved ?? {})) {
      if (DROPPED_OPTIONS.has(key) || key.startsWith('$')) continue;
      if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') options[key] = value;
    }
    return { kind: 'file', file, options };
  } catch (error) {
    return { kind: 'unreadable', file, reason: `${path.basename(file)} cannot be read: ${errorMessage(error).replace(/\.$/, '')}.` };
  }
}
