import type { RunnerLaunch } from './beam.ts';

/** Where a host's runs execute: run workers, or the draft's page. */
export type HostEnvironment = 'node' | 'browser' | 'browser-node';

/** Settings of an engine host, sent by main once the host is started. */
export interface EngineHostSettings {
  runsIn: HostEnvironment;
  workingDirectory: string;
  packageStoreDirectory: string;
  /** Cache of the Browser environment's package bundles, served to the page under RUNNER_DEPS_PATH. */
  browserDepsDirectory: string;
  /** Built run worker entry; resolved by main because electron-vite does not nest `?modulePath`. */
  runWorkerPath: string;
  /** The app's global environment variables at start; later changes arrive as `environment` messages. */
  environment: Record<string, string>;
}

/**
 * Main → engine host: `settings` once, with the renderer's MessagePort, then
 * `environment` on every change. A Browser host also gets `page` answers,
 * with the port to a fresh document when it asked for one.
 */
/** Settings of the host of an Elixir tab. */
export interface BeamHostSettings {
  /** Null when there is no usable Elixir; `unavailable` says why, for the tab. */
  launch: RunnerLaunch | null;
  unavailable?: string;
  workingDirectory: string;
  environment: Record<string, string>;
}

/**
 * Settings of the host of a Gleam tab. It comes with two ports: the
 * renderer's, then one to the app's Gleam compiler.
 */
export interface GleamHostSettings {
  /** The vendored compiler, prelude and stdlib: the app's resources, or packages/engine-gleam/vendor in development. */
  vendorRoot: string;
  /** Built Gleam run worker entry, resolved by main as for JS hosts. */
  runWorkerPath: string;
  workingDirectory: string;
  packageStoreDirectory: string;
  /** The JavaScript the native gleam built for the installed Hex packages. */
  gleamPackagesDirectory: string;
  environment: Record<string, string>;
}

/**
 * Settings of the host of a Gleam tab on the BEAM: an Elixir tab's, and the
 * vendor folder for the script parser. It comes with the renderer's port and
 * one to the app's Gleam compiler.
 */
export interface GleamBeamHostSettings extends BeamHostSettings {
  vendorRoot: string;
  /** The Hex packages' store (main/gleam-packages.ts): their Erlang build and sources. */
  gleamPackagesRoot: string;
}

/**
 * Main → the Gleam compiler process: its vendor folder and the package store
 * once, then a port per Gleam tab's host, and word to read the packages again
 * after a change.
 */
export type GleamCompilerMessage =
  | { type: 'compiler-settings'; vendorRoot: string; packagesRoot: string }
  | { type: 'compiler-connect' }
  | { type: 'compiler-reload-packages'; id: number };

/**
 * The Gleam compiler process → main: it has loaded and works, or has read the
 * packages again (`failure`: why they would not load).
 */
export type GleamCompilerReply =
  | { type: 'compiler-ready' }
  | { type: 'packages-reloaded'; id: number; failure?: string };

export type EngineHostMessage =
  | { type: 'settings'; settings: EngineHostSettings }
  | { type: 'beam-settings'; settings: BeamHostSettings }
  | { type: 'gleam-settings'; settings: GleamHostSettings }
  | { type: 'gleam-beam-settings'; settings: GleamBeamHostSettings }
  /** To a Gleam host, with a port to a new compiler after the old one died; without one, the compiler could not be started. */
  | { type: 'compiler-port' }
  | { type: 'environment'; variables: Record<string, string> }
  | { type: 'page'; id: number; error?: string };

/** Gleam engine host → main: a run found no compiler, start one (answered with `compiler-port`). */
export interface CompilerRequest {
  type: 'compiler-request';
}

/** Browser engine host → main: a fresh document for the next run, or a reset of the page (Stop). */
export interface PageRequest {
  type: 'page';
  id: number;
  action: 'fresh' | 'reset';
}
