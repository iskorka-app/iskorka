import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';

import type { BeamStatus, ToolchainInfo } from '../../shared/beam.ts';
import { RunnerBuildError, ensureRunner } from './runner-build.ts';
import type { RunnerBuild } from './runner-build.ts';
import { findToolchain } from './toolchain.ts';
import type { Toolchain } from './toolchain.ts';

// Finding Elixir and building the runner, for the whole app. Nothing happens
// until something needs it: an Elixir tab, or Check Again in the settings. A
// toolchain once found is remembered in userData: asking the login shell for
// its PATH can take seconds, and the files are checked to still be there
// before it is reused.

const TOOLCHAIN_FILE = 'toolchain.json';

export interface BeamServiceOptions {
  /** userData/beam-runner: the remembered toolchain. */
  folder: string;
  /** Where builds go (a test may share one between launches). */
  cache: string;
  /** The runner's sources. */
  sources: string;
  /** The Erlang of Gleam's libraries, built into the runner. */
  gleamErlang: string;
  /** userData/elixir-packages: Hex and what Mix.install installs. */
  packages: string;
  /** Tests: look only in these folders. */
  searchFolders?: string[];
}

/**
 * Variables of the runner VM: the toolchain's PATH, which an app opened from
 * the Finder does not have (Mix.install calls git, make and the C compiler),
 * and the app's own Mix and Hex homes and install folder, so Mix.install
 * leaves the user's ~/.mix and ~/.hex alone.
 */
export function runnerEnvironment(toolchain: Pick<Toolchain, 'pathEnv'>, packages: string): Record<string, string> {
  return {
    PATH: toolchain.pathEnv,
    MIX_HOME: path.join(packages, 'mix-home'),
    HEX_HOME: path.join(packages, 'hex-home'),
    MIX_INSTALL_DIR: path.join(packages, 'installs'),
  };
}

const info = ({ elixir, erl, elixirVersion, otpRelease }: Toolchain): ToolchainInfo => ({ elixir, erl, elixirVersion, otpRelease });

interface RememberedToolchain {
  configured: string | null;
  toolchain: Toolchain;
}

const stillThere = async (toolchain: Toolchain): Promise<boolean> => {
  try {
    await Promise.all([stat(toolchain.elixir), stat(toolchain.erl), stat(toolchain.mix)]);
    return true;
  } catch {
    return false;
  }
};

export class BeamService {
  private status: BeamStatus = { state: 'unknown' };
  private readonly listeners = new Set<(status: BeamStatus) => void>();
  private configured: string | null = null;
  private check: Promise<RunnerBuild | null> | null = null;
  private build: RunnerBuild | null = null;
  private readonly options: BeamServiceOptions;

  constructor(options: BeamServiceOptions) {
    this.options = options;
  }

  current(): BeamStatus {
    return this.status;
  }

  onChange(listener: (status: BeamStatus) => void): void {
    this.listeners.add(listener);
  }

  /** The Elixir path from the settings changed: what was found before no longer counts. */
  setConfigured(configured: string | null): void {
    if (configured === this.configured) return;
    this.configured = configured;
    this.build = null;
    if (this.status.state !== 'unknown') void this.prepare({ fresh: true });
  }

  /** The runner, found and built if it is not yet; null with the reason in the status. */
  prepare({ fresh = false }: { fresh?: boolean } = {}): Promise<RunnerBuild | null> {
    if (this.build && !fresh) return Promise.resolve(this.build);
    if (this.check && !fresh) return this.check;
    const check = this.run(fresh);
    this.check = check;
    // Whoever awaits the check gets its failure; this chain only clears it, and must not be a second, unhandled one.
    check
      .finally(() => {
        if (this.check === check) this.check = null;
      })
      .catch(() => undefined);
    return check;
  }

  private async run(fresh: boolean): Promise<RunnerBuild | null> {
    this.setStatus({ state: 'searching' });
    const toolchain = await this.toolchain(fresh);
    if (!toolchain) return null;
    this.setStatus({ state: 'building', toolchain: info(toolchain) });
    try {
      const built = await ensureRunner({ toolchain, sources: this.options.sources, gleamErlang: this.options.gleamErlang, cache: this.options.cache });
      const build = { ...built, launch: { ...built.launch, environment: runnerEnvironment(toolchain, this.options.packages) } };
      this.build = build;
      this.setStatus({ state: 'ready', toolchain: info(toolchain) });
      return build;
    } catch (error) {
      const output = error instanceof RunnerBuildError ? error.output : '';
      this.setStatus({ state: 'build-failed', toolchain: info(toolchain), detail: error instanceof Error ? error.message : String(error), output });
      return null;
    }
  }

  private async toolchain(fresh: boolean): Promise<Toolchain | null> {
    const remembered = fresh ? null : await this.remembered();
    if (remembered) return remembered;
    const found = await findToolchain({ configured: this.configured, ...(this.options.searchFolders ? { searchFolders: this.options.searchFolders } : {}) });
    if (!found.ok) {
      this.setStatus({ state: 'missing', problem: found.problem, detail: found.detail, searched: found.searched });
      return null;
    }
    await this.remember(found.toolchain);
    return found.toolchain;
  }

  private async remembered(): Promise<Toolchain | null> {
    // A test's own search folders are not remembered: each test looks for itself.
    if (this.options.searchFolders) return null;
    try {
      const saved = JSON.parse(await readFile(path.join(this.options.folder, TOOLCHAIN_FILE), 'utf8')) as RememberedToolchain;
      return saved.configured === this.configured && (await stillThere(saved.toolchain)) ? saved.toolchain : null;
    } catch {
      return null;
    }
  }

  private async remember(toolchain: Toolchain): Promise<void> {
    if (this.options.searchFolders) return;
    try {
      await mkdir(this.options.folder, { recursive: true });
      const saved: RememberedToolchain = { configured: this.configured, toolchain };
      await writeFile(path.join(this.options.folder, TOOLCHAIN_FILE), JSON.stringify(saved));
    } catch (error) {
      console.warn('cannot remember the Elixir toolchain', error);
    }
  }

  private setStatus(status: BeamStatus): void {
    this.status = status;
    for (const listener of this.listeners) listener(status);
  }
}
