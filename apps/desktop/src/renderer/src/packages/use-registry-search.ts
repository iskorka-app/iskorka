import { useEffect, useState } from 'react';

import type { FoundPackage, PackageError } from '../../../shared/packages.ts';

/** Typing pauses this long before the registry is asked. */
const SEARCH_DELAY_MS = 300;

export interface RegistrySearch {
  /** Null while there is nothing to show: no text, or no answer yet. */
  results: FoundPackage[] | null;
  searching: boolean;
  error: PackageError | null;
}

const IDLE: RegistrySearch = { results: null, searching: false, error: null };

// Searches the registry once typing pauses. An answer to text the user has
// already changed is dropped, so results never jump back to an older query.
export function useRegistrySearch(text: string): RegistrySearch {
  const [search, setSearch] = useState<RegistrySearch>(IDLE);
  const query = text.trim();

  useEffect(() => {
    if (!query) {
      setSearch(IDLE);
      return undefined;
    }
    let current = true;
    setSearch((previous) => ({ ...previous, searching: true }));
    const timer = setTimeout(() => {
      void window.iskorka.searchPackages(query).then((result) => {
        if (!current) return;
        setSearch(result.ok ? { results: result.results, searching: false, error: null } : { results: null, searching: false, error: result.error });
      });
    }, SEARCH_DELAY_MS);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [query]);

  return search;
}
