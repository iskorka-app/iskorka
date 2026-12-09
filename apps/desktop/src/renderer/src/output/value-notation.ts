import { createContext, useContext } from 'react';

import type { Notation } from './format-value.ts';

/** How the shown tab's values are written: JS, or Elixir in an Elixir tab. */
export const ValueNotationContext = createContext<Notation>('js');

export const useValueNotation = (): Notation => useContext(ValueNotationContext);
