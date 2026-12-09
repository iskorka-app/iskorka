import fetch from 'npm-registry-fetch';
import pacote from 'pacote';
import semver from 'semver';

import type { PackageStoreLocation, RegistryOptions } from './package-store.ts';

// What the packages panel asks the registry before an install: packages that
// match a search, and the versions of one package to choose from. Both read
// only, so the installer answers them outside its queue of installs.

/** Results of one search; npm's registry gives at most 250. */
const SEARCH_SIZE = 20;
/** The panel offers the newest versions; older ones can still be typed as `name@version`. */
const VERSIONS_SHOWN = 50;

export interface FoundPackage {
  name: string;
  /** Latest version. */
  version: string;
  description: string;
}

export interface PackageVersions {
  name: string;
  /** dist-tags: `latest` and whatever else the package publishes, e.g. `next`. */
  tags: Record<string, string>;
  /** Newest first, prereleases after releases of the same line. */
  versions: string[];
}

interface SearchResponse {
  objects?: { package?: { name?: string; version?: string; description?: string } }[];
}

export async function searchPackages(text: string, location: PackageStoreLocation, options: RegistryOptions = {}): Promise<FoundPackage[]> {
  // npm's own options name the user's npm cache; ours keeps to the app's download cache.
  const response = (await fetch.json('/-/v1/search', { ...options, cache: location.downloadCacheDirectory, query: { text, size: SEARCH_SIZE } })) as SearchResponse;
  return (response.objects ?? []).flatMap(({ package: found }) =>
    found?.name ? [{ name: found.name, version: found.version ?? '', description: found.description ?? '' }] : [],
  );
}

export async function packageVersions(name: string, location: PackageStoreLocation, options: RegistryOptions = {}): Promise<PackageVersions> {
  const packument = await pacote.packument(name, { ...options, cache: location.downloadCacheDirectory });
  const versions = Object.keys(packument.versions).filter((version) => semver.valid(version)).sort(semver.rcompare).slice(0, VERSIONS_SHOWN);
  return { name, tags: { ...packument['dist-tags'] }, versions };
}
