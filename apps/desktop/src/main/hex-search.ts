import type { FoundGleamPackage, GleamSearchResult, GleamVersionsResult } from '../shared/gleam-packages.ts';

// Hex's public API for the Packages panel of a Gleam tab: search Gleam
// packages, list a package's versions. Installing is the native gleam's
// job (main/gleam-packages.ts); this only helps choose.

/** hex.pm's API; tests point the app at their own (ISKORKA_HEX_API). */
export const HEX_API = 'https://hex.pm/api';
const HEX_TIMEOUT_MS = 15_000;

interface HexPackageJson {
  name?: unknown;
  latest_stable_version?: unknown;
  latest_version?: unknown;
  meta?: { description?: unknown } | null;
  releases?: Array<{ version?: unknown }>;
}

const text = (value: unknown): string | null => (typeof value === 'string' && value.length > 0 ? value : null);

function found(json: HexPackageJson): FoundGleamPackage | null {
  const name = text(json.name);
  const version = text(json.latest_stable_version) ?? text(json.latest_version);
  return name && version ? { name, version, description: text(json.meta?.description) } : null;
}

type Answer<T> = { ok: true; value: T } | { ok: false; error: { code: 'EHEX'; message: string } };

export class HexSearch {
  readonly #api: string;
  readonly #fetch: typeof fetch;

  constructor(api: string, fetchImplementation: typeof fetch) {
    this.#api = api.replace(/\/+$/, '');
    this.#fetch = fetchImplementation;
  }

  /** Gleam packages whose name or description matches, most downloaded first. */
  async search(query: string): Promise<GleamSearchResult> {
    const answer = await this.#get<HexPackageJson[]>(`/packages?search=${encodeURIComponent(`${query} build_tool:gleam`)}&sort=recent_downloads`, query);
    if (!answer.ok) return answer;
    return { ok: true, results: (Array.isArray(answer.value) ? answer.value : []).flatMap((json) => found(json) ?? []) };
  }

  /** A package's versions, newest first, as Hex lists them. */
  async versions(name: string): Promise<GleamVersionsResult> {
    const answer = await this.#get<HexPackageJson>(`/packages/${encodeURIComponent(name)}`, name);
    if (!answer.ok) return answer;
    return { ok: true, versions: (answer.value.releases ?? []).flatMap((release) => text(release.version) ?? []) };
  }

  async #get<T>(path: string, subject: string): Promise<Answer<T>> {
    let response: Response;
    try {
      response = await this.#fetch(`${this.#api}${path}`, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(HEX_TIMEOUT_MS) });
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      return { ok: false, error: { code: 'EHEX', message: `Could not reach hex.pm (${reason}). Check the network or the proxy.` } };
    }
    if (!response.ok) return { ok: false, error: { code: 'EHEX', message: `hex.pm answered ${response.status} for ${subject}.` } };
    try {
      return { ok: true, value: (await response.json()) as T };
    } catch {
      return { ok: false, error: { code: 'EHEX', message: `hex.pm answered ${subject} with something other than JSON.` } };
    }
  }
}
