import { execFile } from 'node:child_process';
import { constants } from 'node:fs';
import { access, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

// The user's Erlang and Elixir. The app does not ship them: it looks where
// people install them. An app started from Finder does not get the shell's
// PATH, so the login shell is asked for it, and the usual places of Homebrew,
// asdf and mise are tried too. A path set in the settings is the only one
// tried when it is there.

export const MIN_ELIXIR_VERSION = '1.18.0';
/** The Erlang of Gleam's libraries, built into the runner, is written for OTP 27 (`~"…"` binaries). */
export const MIN_OTP_RELEASE = '27';

export interface Toolchain {
  elixir: string;
  mix: string;
  /** The `erl` of the Erlang this Elixir runs on. */
  erl: string;
  elixirVersion: string;
  otpRelease: string;
  ertsVersion: string;
  /** PATH for elixir and mix: their folder and erl's first, then the login shell's, then the app's own. */
  pathEnv: string;
}

export type ToolchainProblem = 'not-found' | 'too-old' | 'broken';

export type ToolchainResult =
  | { ok: true; toolchain: Toolchain }
  | { ok: false; problem: ToolchainProblem; detail: string; searched: string[] };

/** How long the login shell may take to print its PATH (an rc file can be slow). */
const SHELL_PATH_TIMEOUT_MS = 5000;
/** `elixir` starts a VM: a second or two on a cold disk. */
const PROBE_TIMEOUT_MS = 20_000;
const SHELL_PATH_MARKER = '__ISKORKA_PATH__';

/** What `elixir` prints about itself, line by line; plain text, as an Elixir too old for JSON must answer too. */
const PROBE_SCRIPT = [
  'erl = if match?({:win32, _}, :os.type()), do: "erl.exe", else: "erl"',
  'IO.puts("erl=" <> Path.join([to_string(:code.root_dir()), "bin", erl]))',
  'IO.puts("elixir=" <> System.version())',
  'IO.puts("otp=" <> System.otp_release())',
  'IO.puts("erts=" <> to_string(:erlang.system_info(:version)))',
].join('\n');

/** How a program of the toolchain is started on this platform. */
export interface Command {
  file: string;
  args: string[];
  /** Windows runs elixir.bat and mix.bat only through cmd. */
  shell: boolean;
}

const quoteForCmd = (arg: string): string => (/^[\w\-.:\\/]+$/.test(arg) ? arg : `"${arg.replaceAll('"', '""')}"`);

/**
 * `file args…` as Node should start it. Windows: a .bat needs a shell, and with
 * one Node joins the arguments unquoted, so they are quoted here; the
 * toolchain's arguments are paths and flags, never code.
 */
export function commandFor(file: string, args: readonly string[], platform: string = process.platform): Command {
  if (platform === 'win32' && /\.(bat|cmd)$/i.test(file)) {
    return { file: quoteForCmd(file), args: args.map(quoteForCmd), shell: true };
  }
  return { file, args: [...args], shell: false };
}

export interface RunResult {
  code: number | null;
  stdout: string;
  stderr: string;
}

/** Runs `command` to its end; `signal` kills it before that. */
export function runCommand(command: Command, options: { cwd?: string; env?: NodeJS.ProcessEnv; timeoutMs: number; signal?: AbortSignal }): Promise<RunResult> {
  return new Promise((resolve) => {
    execFile(
      command.file,
      command.args,
      { cwd: options.cwd, env: options.env, timeout: options.timeoutMs, shell: command.shell, maxBuffer: 16 * 1024 * 1024, windowsHide: true, ...(options.signal ? { signal: options.signal } : {}) },
      (error, stdout, stderr) => {
        const code = error ? (typeof error.code === 'number' ? error.code : null) : 0;
        resolve({ code, stdout: String(stdout), stderr: String(stderr) || (error && code === null ? error.message : '') });
      },
    );
  });
}

const executableNames = (platform: string) => (platform === 'win32' ? { elixir: 'elixir.bat', mix: 'mix.bat' } : { elixir: 'elixir', mix: 'mix' });

/** The login shell's PATH, as a terminal would have it; '' when the shell does not answer in time. */
export async function loginShellPath(platform: string = process.platform): Promise<string> {
  if (platform === 'win32') return process.env.PATH ?? '';
  const shell = process.env.SHELL || '/bin/zsh';
  // Interactive and login, as Terminal starts it: version managers set PATH in rc files.
  const result = await runCommand(commandFor(shell, ['-ilc', `printf '${SHELL_PATH_MARKER}%s${SHELL_PATH_MARKER}' "$PATH"`]), { timeoutMs: SHELL_PATH_TIMEOUT_MS });
  const match = new RegExp(`${SHELL_PATH_MARKER}(.*)${SHELL_PATH_MARKER}`, 's').exec(result.stdout);
  if (!match) console.warn(`${shell} printed no PATH within ${SHELL_PATH_TIMEOUT_MS} ms (exit ${result.code ?? 'none: it timed out or was killed'}); elixir gets the app's own PATH`);
  return match?.[1] ?? '';
}

/** Folders to look in for elixir, first to last, without repeats. */
export function candidateFolders(shellPath: string, platform: string = process.platform, home: string = os.homedir()): string[] {
  const separator = platform === 'win32' ? ';' : ':';
  const wellKnown =
    platform === 'win32'
      ? ['C:\\Program Files\\Elixir\\bin', 'C:\\Program Files (x86)\\Elixir\\bin', path.win32.join(home, 'scoop', 'shims')]
      : [
          '/opt/homebrew/bin',
          '/usr/local/bin',
          path.posix.join(home, '.asdf', 'shims'),
          path.posix.join(home, '.local', 'share', 'mise', 'shims'),
          path.posix.join(home, '.local', 'bin'),
          '/usr/bin',
          '/snap/bin',
        ];
  const folders = [...shellPath.split(separator), ...(process.env.PATH ?? '').split(separator), ...wellKnown].filter((folder) => folder.length > 0);
  return [...new Set(folders)];
}

const isExecutable = async (file: string): Promise<boolean> => {
  try {
    await access(file, constants.X_OK);
    return true;
  } catch {
    return false;
  }
};

/** Compares dotted versions by their numbers: `1.20.5` ≥ `1.20.0`; a pre-release counts as its release. */
export function versionAtLeast(version: string, minimum: string): boolean {
  const parts = (text: string) => text.split(/[.-]/).slice(0, 3).map((part) => Number.parseInt(part, 10) || 0);
  const [have, need] = [parts(version), parts(minimum)];
  for (let index = 0; index < 3; index += 1) {
    if ((have[index] ?? 0) !== (need[index] ?? 0)) return (have[index] ?? 0) > (need[index] ?? 0);
  }
  return true;
}

function parseProbe(stdout: string): Record<string, string> {
  return Object.fromEntries(
    stdout
      .split(/\r?\n/)
      .map((line) => /^(erl|elixir|otp|erts)=(.*)$/.exec(line.trim()))
      .filter((match): match is RegExpExecArray => match !== null)
      .map((match) => [match[1], match[2]]),
  );
}

/**
 * PATH for one elixir: its folder, the login shell's PATH, then the app's own.
 * The last is launchd's when Finder started the app: with it, the system's
 * tools are there even when the shell did not answer, and Homebrew's elixir,
 * a shell script, needs `dirname` and `basename`.
 */
function elixirPath(folder: string, shellPath: string, separator: string): string {
  const folders = [folder, ...shellPath.split(separator), ...(process.env.PATH ?? '').split(separator)].filter((entry) => entry.length > 0);
  return [...new Set(folders)].join(separator);
}

/** Asks one elixir about itself; the problem, if it cannot answer or is too old. */
async function probe(elixir: string, folder: string, shellPath: string, platform: string): Promise<ToolchainResult> {
  const separator = platform === 'win32' ? ';' : ':';
  const pathEnv = elixirPath(folder, shellPath, separator);
  const scripts = await mkdtemp(path.join(os.tmpdir(), 'iskorka-beam-probe-'));
  try {
    const script = path.join(scripts, 'probe.exs');
    await writeFile(script, PROBE_SCRIPT);
    const result = await runCommand(commandFor(elixir, [script], platform), { env: { ...process.env, PATH: pathEnv }, timeoutMs: PROBE_TIMEOUT_MS });
    const answer = parseProbe(result.stdout);
    if (result.code !== 0 || !answer.erl || !answer.elixir || !answer.otp) {
      return { ok: false, problem: 'broken', detail: `${elixir} did not start: ${(result.stderr || result.stdout).trim().slice(0, 2000)}`, searched: [folder] };
    }
    if (!versionAtLeast(answer.elixir, MIN_ELIXIR_VERSION)) {
      return { ok: false, problem: 'too-old', detail: `Elixir ${answer.elixir} at ${elixir}; the runner needs ${MIN_ELIXIR_VERSION} or newer`, searched: [folder] };
    }
    if (!versionAtLeast(answer.otp, MIN_OTP_RELEASE)) {
      return {
        ok: false,
        problem: 'too-old',
        detail: `Elixir ${answer.elixir} on Erlang/OTP ${answer.otp} at ${elixir}; the runner needs Erlang/OTP ${MIN_OTP_RELEASE} or newer`,
        searched: [folder],
      };
    }
    const names = executableNames(platform);
    return {
      ok: true,
      toolchain: {
        elixir,
        mix: path.join(path.dirname(elixir), names.mix),
        erl: answer.erl,
        elixirVersion: answer.elixir,
        otpRelease: answer.otp,
        ertsVersion: answer.erts ?? '',
        pathEnv: [path.dirname(answer.erl), pathEnv].join(separator),
      },
    };
  } finally {
    await rm(scripts, { recursive: true, force: true });
  }
}

export interface FindOptions {
  /** From the settings: an elixir executable or its folder; when set, nothing else is tried. */
  configured?: string | null;
  platform?: string;
  /** Tests: these folders instead of the shell's PATH and the usual places. */
  searchFolders?: string[];
}

/** The first elixir that answers and is new enough; else what went wrong with the first one found. */
export async function findToolchain({ configured = null, platform = process.platform, searchFolders }: FindOptions = {}): Promise<ToolchainResult> {
  const names = executableNames(platform);
  const shellPath = searchFolders ? searchFolders.join(platform === 'win32' ? ';' : ':') : await loginShellPath(platform);
  const folders = configured
    ? [path.basename(configured) === names.elixir ? path.dirname(configured) : configured]
    : (searchFolders ?? candidateFolders(shellPath, platform));
  let firstProblem: ToolchainResult | null = null;
  for (const folder of folders) {
    const elixir = path.join(folder, names.elixir);
    if (!(await isExecutable(elixir))) continue;
    const result = await probe(elixir, folder, shellPath, platform);
    if (result.ok) return result;
    firstProblem ??= result;
  }
  if (firstProblem && !firstProblem.ok) return { ...firstProblem, searched: folders };
  const where = configured ? `in ${configured}` : 'on the PATH of the login shell or where Homebrew, asdf and mise put it';
  return { ok: false, problem: 'not-found', detail: `No ${names.elixir} ${where}`, searched: folders };
}
