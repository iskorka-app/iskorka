// The part of @npmcli/config (npm's own config loader, ISC) the installer
// uses; the package ships no typings.

declare module '@npmcli/config' {
  interface ConfigOptions {
    definitions: unknown;
    shorthands: unknown;
    flatten: unknown;
    nerfDarts?: string[];
    /** Where npm's builtin npmrc would be. */
    npmPath: string;
    env?: NodeJS.ProcessEnv;
    argv?: string[];
    platform?: NodeJS.Platform;
    execPath?: string;
    cwd?: string;
    excludeNpmCwd?: boolean;
    warn?: boolean;
  }

  export default class Config {
    constructor(options: ConfigOptions);
    load(): Promise<void>;
    /** Options as npm hands them to arborist and pacote, `//host/:_authToken` and `@scope:registry` keys included. */
    readonly flat: Record<string, unknown>;
    readonly localPrefix: string;
  }
}

// CommonJS whose exports Node's ESM loader cannot name: a default import only.
declare module '@npmcli/config/lib/definitions/index.js' {
  const npmDefinitions: { definitions: unknown; shorthands: unknown; flatten: unknown; nerfDarts: string[] };
  export default npmDefinitions;
}
