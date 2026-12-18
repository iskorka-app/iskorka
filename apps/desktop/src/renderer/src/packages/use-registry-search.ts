import { useEffect, useState } from 'react';


/** Typing pauses this long before the registry is asked. */
const SEARCH_DELAY_MS = 300;

export interface RegistrySearch<Found> {
  /** Null while there is nothing to show: no text, or no answer yet. */
  results: Found[] | null;
  searching: boolean;
  error: { message: string } | null;
}

/** A registry's search, as main answers it: npm's or Hex's. */
export type SearchRegistry<Found> = (query: string) => Promise<{ ok: true; results: Found[] } | { ok: false; error: { message: string } }>;

// Searches a registry once typing pauses. An answer to text the user has
// already changed is dropped, so results never jump back to an older query.
export function useRegistrySearch<Found>(text: string, searchRegistry: SearchRegistry<Found>): RegistrySearch<Found> {
  const [search, setSearch] = useState<RegistrySearch<Found>>({ results: null, searching: false, error: null });
  const query = text.trim();

  useEffect(() => {
    if (!query) {
      setSearch({ results: null, searching: false, error: null });
      return undefined;
    }
    let current = true;
    setSearch((previous) => ({ ...previous, searching: true }));
    const timer = setTimeout(() => {
      void searchRegistry(query).then((result) => {
        if (!current) return;
        setSearch(result.ok ? { results: result.results, searching: false, error: null } : { results: null, searching: false, error: result.error });
      });
    }, SEARCH_DELAY_MS);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [query, searchRegistry]);

  return search;
}
