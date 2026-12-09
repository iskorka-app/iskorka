import { useEffect, useState } from 'react';

import type { Snippet } from '../../../shared/snippets.ts';

/** The snippets of the snippets folder, by name, as main reads them. */
export function useSnippets(): readonly Snippet[] {
  const [snippets, setSnippets] = useState<readonly Snippet[]>([]);
  useEffect(() => {
    let current = true;
    window.iskorka.listSnippets().then(
      (loaded) => {
        if (current) setSnippets(loaded);
      },
      (error: unknown) => console.error('cannot read snippets', error),
    );
    const off = window.iskorka.onSnippetsChange(setSnippets);
    return () => {
      current = false;
      off();
    };
  }, []);
  return snippets;
}
