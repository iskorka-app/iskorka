// Errors of arborist, pacote and the registry, told the way a user acts on
// them: which package, and whether to fix the name, the version, the token or
// the network. The code stays npm's, so the UI and tests can tell them apart.

export interface PackageError {
  code: string;
  message: string;
}

interface NpmError {
  code?: string;
  message?: string;
  statusCode?: number;
  pkgid?: string;
  wanted?: string;
  uri?: string;
  url?: string;
  /** npm-pick-manifest puts the package name here in ETARGET errors. */
  name?: string;
}

const NETWORK_CODES = new Set(['ENOTFOUND', 'ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT', 'EAI_AGAIN', 'ENETUNREACH', 'EHOSTUNREACH', 'ERR_SOCKET_TIMEOUT']);
const ACCESS_CODES = new Set(['E401', 'E403']);

/** `name@spec` or `@scope/name@spec` → `name` / `@scope/name`. */
function packageNameOf(pkgid: string): string {
  const versionAt = pkgid.indexOf('@', 1);
  return versionAt === -1 ? pkgid : pkgid.slice(0, versionAt);
}

/** Network errors of minipass-fetch name the URL only in their message. */
const REQUEST_URL = /request to (\S+) failed/;

function hostOf(url: string | undefined): string {
  if (!url) return 'the registry';
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

/** The registry could not be reached at all, as opposed to answering with an error. */
export function isNetworkError(error: unknown): boolean {
  const code = typeof error === 'object' && error !== null ? (error as NpmError).code : undefined;
  return code !== undefined && NETWORK_CODES.has(code);
}

export function describeInstallError(error: unknown): PackageError {
  const npmError = (typeof error === 'object' && error !== null ? error : {}) as NpmError;
  const code = npmError.code ?? 'EUNKNOWN';
  const message = npmError.message ?? String(error);
  if (code === 'E404') {
    const name = npmError.pkgid ? packageNameOf(npmError.pkgid) : undefined;
    return { code, message: name ? `No package named ${name} in the registry.` : 'The registry has no such package.' };
  }
  if (code === 'ETARGET') {
    const wanted = npmError.wanted ? ` matches ${npmError.wanted}` : '';
    const name = npmError.name ?? 'the package';
    return { code, message: `No version of ${name}${wanted}.` };
  }
  if (ACCESS_CODES.has(code)) {
    return { code, message: `${hostOf(npmError.uri ?? npmError.url)} refused access (${code.slice(1)}). Check the registry token.` };
  }
  if (code === 'ENOTCACHED') return { code, message: 'Not in the download cache, and the network is off.' };
  if (NETWORK_CODES.has(code)) {
    const url = npmError.uri ?? npmError.url ?? REQUEST_URL.exec(message)?.[1];
    return { code, message: `Could not reach ${hostOf(url)} (${code}). Check the network or the proxy.` };
  }
  return { code, message };
}
