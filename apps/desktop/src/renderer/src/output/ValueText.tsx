import { Fragment } from 'react';

import type { ValueToken } from './format-value.ts';

/** A formatted value in the theme's syntax colours; plain text and punctuation stay text nodes. */
export function ValueText({ tokens }: { tokens: readonly ValueToken[] }) {
  return tokens.map((token, index) =>
    token.kind ? (
      <span key={index} className={`value-token value-token-${token.kind}`}>
        {token.text}
      </span>
    ) : (
      <Fragment key={index}>{token.text}</Fragment>
    ),
  );
}
