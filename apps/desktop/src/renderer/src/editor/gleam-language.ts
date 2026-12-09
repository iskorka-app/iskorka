import type * as Monaco from 'monaco-editor';

// Gleam for Monaco, which knows no Gleam: a Monarch
// tokenizer with the token names the app's themes colour (theme/apply-theme.ts),
// brackets and comments. Keywords are those of the compiler's lexer
// (compiler-core/src/parse/token.rs, v1.18.1).

const KEYWORDS = ['as', 'assert', 'auto', 'case', 'const', 'delegate', 'derive', 'echo', 'else', 'fn', 'if', 'implement', 'import', 'let', 'macro', 'opaque', 'panic', 'pub', 'test', 'todo', 'type', 'use'];

const tokens: Monaco.languages.IMonarchLanguage = {
  defaultToken: '',
  keywords: KEYWORDS,
  brackets: [
    { open: '{', close: '}', token: 'delimiter.bracket' },
    { open: '[', close: ']', token: 'delimiter.bracket' },
    { open: '(', close: ')', token: 'delimiter.parenthesis' },
  ],
  tokenizer: {
    root: [
      // `//`, `///` and `////`: Gleam has no block comments.
      [/\/\/.*$/, 'comment'],
      [/@[a-z_][a-zA-Z0-9_]*/, 'keyword'],
      [/"/, 'string', '@string'],
      [/0[bB][01_]+|0[oO][0-7_]+|0[xX][0-9a-fA-F_]+/, 'number'],
      [/\d[\d_]*(\.[\d_]*([eE]-?\d[\d_]*)?)?/, 'number'],
      // Types and constructors, True, False and Nil among them.
      [/[A-Z][a-zA-Z0-9_]*/, 'type.identifier'],
      [/[a-z_][a-zA-Z0-9_]*/, { cases: { '@keywords': 'keyword', '@default': 'identifier' } }],
      [/[{}()[\]]/, '@brackets'],
      [/\|>|<>|->|<-|\.\.|==|!=|<=\.?|>=\.?|<\.?|>\.?|\+\.?|-\.?|\*\.?|\/\.?|%|&&|\|\||[=!|:#,.]/, 'delimiter'],
      [/\s+/, 'white'],
    ],
    string: [
      [/[^\\"]+/, 'string'],
      [/\\(u\{[0-9a-fA-F]+\}|.)/, 'string.escape'],
      [/"/, 'string', '@pop'],
    ],
  },
};

const configuration: Monaco.languages.LanguageConfiguration = {
  comments: { lineComment: '//' },
  brackets: [
    ['{', '}'],
    ['[', ']'],
    ['(', ')'],
  ],
  autoClosingPairs: [
    { open: '{', close: '}' },
    { open: '[', close: ']' },
    { open: '(', close: ')' },
    { open: '"', close: '"', notIn: ['string', 'comment'] },
  ],
  surroundingPairs: [
    { open: '{', close: '}' },
    { open: '[', close: ']' },
    { open: '(', close: ')' },
    { open: '"', close: '"' },
  ],
};

export function registerGleam(monaco: typeof Monaco): void {
  monaco.languages.register({ id: 'gleam', extensions: ['.gleam'], aliases: ['Gleam'] });
  monaco.languages.setMonarchTokensProvider('gleam', tokens);
  monaco.languages.setLanguageConfiguration('gleam', configuration);
}
