// Elixir tabs run on the user's own Erlang and Elixir. Main finds them and
// compiles the runner with them; the renderer shows where that stands, in the
// settings and in an Elixir tab.

/** Renderer → main: where finding Elixir and building the runner stand. */
export const BEAM_STATUS_CHANNEL = 'beam:status';
/** Renderer → main: look for Elixir again and build the runner if needed (Check Again, first Elixir tab). */
export const BEAM_CHECK_CHANNEL = 'beam:check';
/** Main → renderer: the status changed. */
export const BEAM_STATUS_CHANGED_CHANNEL = 'beam:status-changed';

export interface ToolchainInfo {
  elixir: string;
  erl: string;
  elixirVersion: string;
  otpRelease: string;
}

export type BeamStatus =
  /** Nothing looked for yet: no Elixir tab and no Check yet. */
  | { state: 'unknown' }
  | { state: 'searching' }
  | { state: 'building'; toolchain: ToolchainInfo }
  | { state: 'ready'; toolchain: ToolchainInfo }
  /** No usable Elixir: none found, too old, or one that does not start. */
  | { state: 'missing'; problem: 'not-found' | 'too-old' | 'broken'; detail: string; searched: string[] }
  /** Elixir is there, but the runner did not compile or start with it. */
  | { state: 'build-failed'; toolchain: ToolchainInfo; detail: string; output: string };

export type BeamState = BeamStatus['state'];

/** Ways to install Elixir, shown when it is missing. */
export const ELIXIR_INSTALL_HINTS: readonly string[] = [
  'Homebrew: brew install elixir',
  'asdf: asdf install erlang latest && asdf install elixir latest',
  'mise: mise use -g erlang elixir',
  'Others: elixir-lang.org/install',
];

/** How the host starts the runner: what `BeamRunner.Launch.json/1` printed for the build. */
export interface RunnerLaunch {
  command: string;
  args: string[];
  /** The fd the runner answers on: 3, or 1 on Windows (fd 3 fails there). */
  protocolFd: number;
  /** Variables the runner VM needs (the toolchain's PATH, where Mix.install keeps packages); a tab's own variables win. */
  environment?: Readonly<Record<string, string>>;
}
