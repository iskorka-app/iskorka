// The code with everything that is not code blanked out: comments, the insides
// of strings, templates and regular expressions. Offsets and line breaks stay,
// so a match in the masked code points at the same spot of the original.
// Not a parser: it has to work on code that is still being typed. A string or
// a regular expression ends at its line's end at the latest; an open comment
// or template runs to the end of the code, as TypeScript reads them.

/** One lexical piece at a time, in code. The order matters: comments before a lone slash. */
const PIECE = /\/\/[^\n]*|\/\*[^]*?(?:\*\/|$)|(['"])(?:\\[^]|(?!\1)[^\\\n])*\1?|[\p{ID_Continue}$]+|\s+|[^]/uy;
/** A template's text, up to its end or its next substitution. */
const TEMPLATE_TEXT = /(?:\\[^]|(?!\$\{)[^\\`])*/uy;
/** From the opening slash; a slash inside a class does not close it. */
const REGULAR_EXPRESSION = /\/(?:\\[^\n]|\[(?:\\[^\n]|[^\]\\\n])*\]|[^/\\[\n])+\//uy;
/** After a value a slash divides, and after `<` it closes a JSX tag; anywhere else it opens a regular expression. */
const NO_EXPRESSION_AFTER = /[\p{ID_Continue}$)\]}'"`<]$/u;
/** Words an expression follows. */
const KEYWORD_BEFORE_EXPRESSION = /^(?:await|case|delete|do|else|in|instanceof|new|of|return|throw|typeof|void|yield)$/;

const blank = (text: string): string => text.replace(/[^\r\n]/g, ' ');

function matchAt(pattern: RegExp, code: string, offset: number): string {
  pattern.lastIndex = offset;
  return pattern.exec(code)?.[0] ?? '';
}

export function maskNonCode(code: string): string {
  let masked = '';
  /** The last piece that is neither a space nor a comment. */
  let previous = '';
  /** Open braces inside each template substitution the offset is in, innermost last. */
  const substitutions: number[] = [];

  const skipTemplateText = (): void => {
    masked += blank(matchAt(TEMPLATE_TEXT, code, masked.length));
    if (code.startsWith('${', masked.length)) {
      masked += '${';
      previous = '{';
      substitutions.push(0);
    } else if (masked.length < code.length) {
      masked += code.charAt(masked.length);
      previous = '`';
    }
  };

  while (masked.length < code.length) {
    const piece = matchAt(PIECE, code, masked.length) || code.charAt(masked.length);
    const innermost = substitutions.length - 1;
    if (piece.startsWith('//') || piece.startsWith('/*')) {
      masked += blank(piece);
      continue;
    }
    if (piece === '/' && (KEYWORD_BEFORE_EXPRESSION.test(previous) || !NO_EXPRESSION_AFTER.test(previous))) {
      masked += blank(matchAt(REGULAR_EXPRESSION, code, masked.length)) || piece;
      previous = ')';
      continue;
    }
    if (piece === '`') {
      masked += piece;
      skipTemplateText();
      continue;
    }
    if (piece === '}' && substitutions[innermost] === 0) {
      substitutions.pop();
      masked += piece;
      skipTemplateText();
      continue;
    }
    if (piece === '{' && innermost >= 0) substitutions[innermost] = (substitutions[innermost] ?? 0) + 1;
    if (piece === '}' && innermost >= 0) substitutions[innermost] = (substitutions[innermost] ?? 0) - 1;
    const quote = piece.charAt(0);
    const isString = quote === '"' || quote === "'";
    const isClosed = isString && piece.length > 1 && piece.endsWith(quote);
    masked += isString ? quote + blank(piece.slice(1, isClosed ? -1 : undefined)) + (isClosed ? quote : '') : piece;
    if (piece.trim() !== '') previous = isString ? quote : piece;
  }
  return masked;
}
