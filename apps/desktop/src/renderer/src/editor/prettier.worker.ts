import { format } from 'prettier/standalone';
import * as estree from 'prettier/plugins/estree';

import type { FormatRequest, FormatResponse } from './prettier.ts';

// Prettier in a worker of its own: a large file takes it long enough to drop
// frames on the page. The parser of a language loads with its first format.
// JSX is on in both languages, so the file names are .tsx and .jsx, as the
// editor's models are.
const PARSERS = {
  typescript: { parser: 'typescript', filepath: 'code.tsx', load: () => import('prettier/plugins/typescript') },
  javascript: { parser: 'babel', filepath: 'code.jsx', load: () => import('prettier/plugins/babel') },
} as const;

const reply = (response: FormatResponse): void => self.postMessage(response);

self.onmessage = async ({ data: { id, code, language, options } }: MessageEvent<FormatRequest>) => {
  const { parser, filepath, load } = PARSERS[language];
  try {
    const formatted = await format(code, { ...options, parser, filepath, plugins: [estree, await load()] });
    reply({ id, ok: true, code: formatted });
  } catch (error) {
    // A syntax error's message is one line, then a code frame the editor already shows.
    const message = error instanceof Error ? error.message : String(error);
    reply({ id, ok: false, error: message.split('\n')[0] ?? message });
  }
};
