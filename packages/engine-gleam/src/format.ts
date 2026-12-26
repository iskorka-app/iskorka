import { spawn } from 'node:child_process';

import { parseCompilerReport } from './diagnostics.ts';
import { isStatement } from './script-mode.ts';
import type { ScriptItem, ScriptParser } from './script-parser.ts';
import { scanSource } from './source-scan.ts';
import { probedSyntaxError, syntaxProbe } from './syntax-error.ts';

// Format Document of a Gleam tab: `gleam format` of the app's native gleam.
// It reads modules only, and a script has statements between its definitions.
// Each stretch of statements becomes the body of a function right where it
// stands, so nothing changes its order, and comes out of it again after.
//
// `gleam format` moves a comment at the end of a line to a line below. A `//?`
// there would no longer show the line's value, so it goes back up. Other
// comments stay where gleam puts them, as in any formatted Gleam file.

export type FormatResult = { ok: true; code: string } | { ok: false; error: string };

export interface FormatOptions {
  /** The native gleam. */
  gleam: string;
  parser: ScriptParser;
}

const FORMAT_TIMEOUT_MS = 10_000;

/** The function around a stretch of statements. */
const BODY_OPENING = 'fn iskorka_statements() {';
/** Its last statement: gleam adds a `todo` to a body that ends in a `use` or has only comments. */
const BODY_END = 'iskorka_end';
const BODY_INDENT = '  ';

/** A `//?` at the end of a line of code, while gleam formats: the rest of the comment follows. */
const TRAILING_MARK = '//iskorka-trailing:';
/** A doc comment among statements, which gleam would move to the end of the file. */
const DOC_MARK = '//iskorka-doc:';
const DOC_COMMENT = '///';

/** The app's environment without FORCE_COLOR (a terminal's), which colours gleam's report even into a pipe. */
function plainEnvironment(): NodeJS.ProcessEnv {
  const { FORCE_COLOR: _forced, ...plain } = process.env;
  return { ...plain, NO_COLOR: '1' };
}

const isBlank = (text: string): boolean => text.trim() === '';

interface Replacement {
  start: number;
  end: number;
  text: string;
}

/** The part of the source around a stretch of statements, whole lines of comments included. */
interface Stretch {
  start: number;
  end: number;
}

function stretchesOf(source: string, items: readonly ScriptItem[]): Stretch[] {
  const stretches: Stretch[] = [];
  items.forEach((item, index) => {
    if (!isStatement(item)) return;
    const next = items[index + 1];
    const lineEnd = source.indexOf('\n', item.end);
    // Up to the end of the line, for a comment there; up to the end of the source, for the comments after all code.
    const end = next ? Math.min(next.start, lineEnd === -1 ? source.length : lineEnd) : source.length;
    const previous = items[index - 1];
    const last = stretches.at(-1);
    if (previous && isStatement(previous) && last) last.end = end;
    else stretches.push({ start: previous?.end ?? 0, end });
  });
  return stretches;
}

/** The source as a module gleam can format. */
function toModule(source: string, items: readonly ScriptItem[]): string {
  const { comments } = scanSource(source);
  const stretches = items.some((item) => item.kind === 'function' && item.name === 'main' && item.isPublic === true) ? [] : stretchesOf(source, items);
  const replacements: Replacement[] = stretches.flatMap(({ start, end }) => [
    { start, end: start, text: `\n${BODY_OPENING}\n` },
    { start: end, end, text: `\n${BODY_END}\n}\n` },
  ]);
  for (const { start, magic } of comments) {
    const lineStart = source.lastIndexOf('\n', start) + 1;
    if (magic && !isBlank(source.slice(lineStart, start))) replacements.push({ start, end: start + 2, text: TRAILING_MARK });
    else if (source.startsWith(DOC_COMMENT, start) && stretches.some((stretch) => start >= stretch.start && start < stretch.end)) replacements.push({ start, end: start + 2, text: DOC_MARK });
  }
  replacements.sort((a, b) => a.start - b.start);
  let module = '';
  let copied = 0;
  for (const { start, end, text } of replacements) {
    module += source.slice(copied, start) + text;
    copied = end;
  }
  return module + source.slice(copied);
}

/** The tab's code in a formatted module of `toModule`. */
function fromModule(module: string): string {
  const { comments, stringLines } = scanSource(module);
  const commentOf = new Map(comments.map((comment) => [comment.line, comment]));
  const lines: string[] = [];
  /** Whether the last line kept has a comment: nothing can follow it there. */
  let hasComment = false;
  let inBody = false;
  let offset = 0;
  module.split('\n').forEach((text, index) => {
    const line = index + 1;
    const lineStart = offset;
    offset += text.length + 1;
    const isInString = stringLines.has(line);
    if (!isInString && text === BODY_OPENING) {
      inBody = true;
      return;
    }
    if (!isInString && inBody && text === BODY_INDENT + BODY_END) {
      while (lines.length > 0 && isBlank(lines.at(-1) ?? '')) lines.pop();
      return;
    }
    if (!isInString && inBody && text === '}') {
      inBody = false;
      return;
    }
    const comment = commentOf.get(line);
    const commentAt = comment ? comment.start - lineStart : text.length;
    const before = text.slice(0, commentAt);
    const code = !isInString && inBody && before.startsWith(BODY_INDENT) ? before.slice(BODY_INDENT.length) : before;
    const marked = text.slice(commentAt);
    const mark = [TRAILING_MARK, DOC_MARK].find((candidate) => marked.startsWith(candidate));
    const note = mark === undefined ? marked : `//${marked.slice(mark.length)}`;
    const above = lines.at(-1) ?? '';
    if (mark === TRAILING_MARK && isBlank(before) && !isBlank(above) && !hasComment) lines[lines.length - 1] = `${above} ${note}`;
    else lines.push(code + note);
    hasComment = comment !== undefined;
  });
  return lines.join('\n');
}

/** What `gleam format` makes of a module; its report when it cannot read it. Rejects when gleam does not work. */
function runFormat(gleam: string, module: string): Promise<{ ok: true; code: string } | { ok: false; report: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(gleam, ['format', '--stdin'], { env: plainEnvironment(), stdio: 'pipe', windowsHide: true, timeout: FORMAT_TIMEOUT_MS, killSignal: 'SIGKILL' });
    const output: Buffer[] = [];
    const report: Buffer[] = [];
    child.stdout.on('data', (chunk: Buffer) => output.push(chunk));
    child.stderr.on('data', (chunk: Buffer) => report.push(chunk));
    // Written to a gleam that is gone already: its end says what there is to say.
    child.stdin.on('error', () => undefined);
    child.once('error', (error) => reject(new Error(`gleam did not start (${error.message})`)));
    child.once('close', (code, signal) => {
      if (signal !== null) reject(new Error(`gleam format was ended (${signal})`));
      else if (code === 0) resolve({ ok: true, code: Buffer.concat(output).toString('utf8') });
      else resolve({ ok: false, report: Buffer.concat(report).toString('utf8') });
    });
    child.stdin.end(module);
  });
}

const firstLine = (text: string): string => text.split('\n')[0] ?? '';

/** The syntax error the parser stopped at, in the compiler's words and on the tab's line. */
async function syntaxErrorOf(source: string, stoppedAt: number | null, { gleam, parser }: FormatOptions): Promise<string> {
  const probe = syntaxProbe(source, stoppedAt, parser);
  const probed = await runFormat(gleam, probe.module);
  const error = probed.ok ? undefined : probedSyntaxError({ ok: false, error: probed.report, warnings: [] }, probe, source);
  return error ? `${firstLine(error.message)} (line ${error.line})` : `the code cannot be read from line ${probe.lastLine}`;
}

/** A tab's code as `gleam format` writes it, or why it cannot be formatted. */
export async function formatGleam(source: string, options: FormatOptions): Promise<FormatResult> {
  if (isBlank(source)) return { ok: true, code: source };
  // gleam writes \n only: the code gets the line breaks it had.
  const isWindowsText = source.includes('\r\n');
  const text = isWindowsText ? source.replaceAll('\r\n', '\n') : source;
  try {
    const parsed = options.parser.parse(text);
    if (!parsed.ok) return { ok: false, error: await syntaxErrorOf(text, parsed.offset, options) };
    const result = await runFormat(options.gleam, toModule(text, parsed.items));
    if (!result.ok) return { ok: false, error: parseCompilerReport(result.report)[0]?.title ?? 'gleam cannot read this code' };
    const code = fromModule(result.code);
    return { ok: true, code: isWindowsText ? code.replaceAll('\n', '\r\n') : code };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}
