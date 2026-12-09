import remapping from '@jridgewell/remapping';
import type { SourceMapInput } from '@jridgewell/remapping';
import MagicString from 'magic-string';
import type { DecodedSourceMap } from 'magic-string';
import path from 'node:path';
import { parseSync } from 'oxc-parser';
import type { EcmaScriptModule } from 'oxc-parser';

import type { ConsoleLevel } from '@iskorka/engine-protocol';

import { compileModule, langFor } from '../runtime/transpile.ts';
import { indexAst } from './ast.ts';
import type { AstIndex, AstNode } from './ast.ts';
import { blockFormTarget, consoleCallLevel, expressionEndingAt, loopBindingsExpression, topLevelBindings } from './probe-targets.ts';
import type { ProbeTarget } from './probe-targets.ts';

/** Local names the instrumented module uses for the probe runtime. */
interface ProbeNames {
  probe: string;
  probeMember: string;
  probeChainLink: string;
  chainStep: string;
  probeConsole: string;
  loopTripped: string;
  loopEnter: string;
  loopTrip: string;
  /** Prefix of the per-loop variables of the loop guard. */
  loopState: string;
}

const NAME_PREFIX = '__cr';
const NAME_SUFFIX_RADIX = 36;

// The probe runtime is bound in the module scope of the tab code, so its names
// must not collide with the user's: pick a suffix that does not occur in the
// source at all. Local bindings keep hot-loop probes as fast as plain calls.
function chooseProbeNames(source: string): ProbeNames {
  let suffix = '';
  do suffix = Math.random().toString(NAME_SUFFIX_RADIX).slice(2, 8);
  while (source.includes(`${NAME_PREFIX}${suffix}`));
  const base = `${NAME_PREFIX}${suffix}`;
  return {
    probe: `${base}_probe`,
    probeMember: `${base}_member`,
    probeChainLink: `${base}_chainLink`,
    chainStep: `${base}_chainStep`,
    probeConsole: `${base}_console`,
    loopTripped: `${base}_loopTripped`,
    loopEnter: `${base}_loopEnter`,
    loopTrip: `${base}_loopTrip`,
    loopState: `${base}_loop`,
  };
}

export type ProbeKind = 'auto-log' | 'magic-comment' | 'logpoint' | 'console';

/** 1-based line, 0-based UTF-16 column, matching Monaco positions. */
export interface Position {
  line: number;
  column: number;
}

export interface ProbeSite {
  id: number;
  kind: ProbeKind;
  /** Line whose entry shows the value. */
  line: number;
  start: Position;
  end: Position;
  /** Set for console probes. */
  level?: ConsoleLevel;
  /**
   * Set when the probe's helper call sits where V8 names the expression in an
   * error (callee, constructor, iterable): the helper and the code it stands
   * for, so runtime/tab-text.ts can put that code back into the message.
   */
  standsFor?: { helper: 'probe' | 'member' | 'chainLink' | 'console'; text: string };
}

export interface InstrumentDiagnostic {
  line: number;
  message: string;
}

/** A module the tab code asks for by a string: static import, `export … from` or `import('…')`. */
export interface ImportSite {
  specifier: string;
  line: number;
}

export interface InstrumentOptions {
  /** Virtual path of the tab code; its extension picks the language. */
  filename: string;
  /** Global object holding the probe runtime (probe, probeMember, probeChainLink, chainStep, probeConsole). */
  runtimeGlobal: string;
  /** Declare `require` for the tab code, unless the code binds its own at top level. */
  provideRequire?: boolean;
  /** 1-based lines with a logpoint. */
  logpoints?: readonly number[];
  /** Guard every loop (runtime/loop-guard.ts); unset leaves loops as they are. */
  loopGuard?: InstrumentLoopGuard;
}

export interface InstrumentLoopGuard {
  /** Global object holding the loop guard runtime (tripped, enter, trip). */
  runtimeGlobal: string;
  /** Watch the shared flag the time limit raises. */
  time: boolean;
  /** Iterations one run of a loop may make; written into the code as a constant. */
  iterations?: number;
}

export interface InstrumentResult {
  /** ES module with an inline source map back to the tab code. */
  code: string;
  probes: ProbeSite[];
  diagnostics: InstrumentDiagnostic[];
  /** In source order; a failed import has no stack frame in the tab code, so the run finds its line here. */
  imports: ImportSite[];
}

// Runtime sources run through Node's strip-only TypeScript, so no parameter
// properties, enums or namespaces here.
export class InstrumentSyntaxError extends Error {
  readonly position: Position;

  constructor(message: string, position: Position) {
    super(message);
    this.name = 'InstrumentSyntaxError';
    this.position = position;
  }
}

interface PlannedProbe {
  kind: ProbeKind;
  line: number;
  target: ProbeTarget;
  transform?: string;
}

interface Comment {
  type: 'Line' | 'Block';
  value: string;
  start: number;
  end: number;
}

const LINE_MAGIC = /^\?(?:\s+([\s\S]*\S))?\s*$/;
// A string literal at the top of a module is a directive to JS, but a user
// typing 'hello' on line 1 wants to see it; only real directives stay silent.
// Auto-logging a non-directive string turns it into a plain expression, which
// changes nothing because modules are strict anyway.
const KNOWN_DIRECTIVES = new Set(['use strict', 'use client', 'use server', 'use asm']);
const BLOCK_MAGIC = '?';
const WHITESPACE = /\s/;

// Tab code always parses as TSX: both JS languages, TypeScript and JavaScript,
// have JSX on, so `<T>(x) => x` and `<Type>value` read as JSX tags. The syntax
// error then says how to write them instead.
const GENERIC_ARROW = /<\s*([A-Za-z_$][\w$]*)\s*>\s*\([^)]*\)\s*(?::[^=]*)?=>/;
const TYPE_ASSERTION = /<\s*([A-Za-z_$][\w$.]*(?:\[\])*)\s*>\s*([A-Za-z_$][\w$.]*)/;

function tsxHint(lineText: string): string | undefined {
  const arrow = GENERIC_ARROW.exec(lineText);
  if (arrow) return `in TSX a generic arrow function reads as a JSX tag; write <${arrow[1]},>(…) => … instead`;
  const assertion = lineText.includes('</') ? null : TYPE_ASSERTION.exec(lineText);
  if (assertion) return `in TSX <${assertion[1]}> reads as a JSX tag; write ${assertion[2]} as ${assertion[1]} instead`;
  return undefined;
}

interface LineTable {
  lineCount: number;
  positionOf: (offset: number) => Position;
  /** Offset just past the last character of a 1-based line, before its newline. */
  lineEnd: (line: number) => number;
}

function createLineTable(source: string): LineTable {
  const lineStarts = [0];
  for (let index = 0; index < source.length; index += 1) if (source[index] === '\n') lineStarts.push(index + 1);
  const positionOf = (offset: number): Position => {
    let low = 0;
    let high = lineStarts.length - 1;
    while (low < high) {
      const middle = (low + high + 1) >> 1;
      if (lineStarts[middle] <= offset) low = middle;
      else high = middle - 1;
    }
    return { line: low + 1, column: offset - lineStarts[low] };
  };
  const lineEnd = (line: number): number => (line < lineStarts.length ? lineStarts[line] - 1 : source.length);
  return { lineCount: lineStarts.length, positionOf, lineEnd };
}

/**
 * The comment covering `index`, if any. Comments come from the parser sorted
 * by position, so this is a binary search: scanning code offsets stays linear
 * in the size of the code, not in code size × comment count.
 */
function commentAt(comments: Comment[], index: number): Comment | undefined {
  let low = 0;
  let high = comments.length - 1;
  while (low <= high) {
    const middle = (low + high) >> 1;
    const comment = comments[middle] as Comment;
    if (index < comment.start) high = middle - 1;
    else if (index >= comment.end) low = middle + 1;
    else return comment;
  }
  return undefined;
}

// Last offset before `from` holding code: skips whitespace, comments and,
// optionally, statement-ending semicolons. Returns -1 when none is left.
function previousCodeOffset(source: string, from: number, comments: Comment[], skipSemicolons: boolean): number {
  let index = from - 1;
  while (index >= 0) {
    const comment = commentAt(comments, index);
    if (comment) index = comment.start - 1;
    else if (WHITESPACE.test(source[index]) || (skipSemicolons && source[index] === ';')) index -= 1;
    else return index;
  }
  return -1;
}

// First offset at or after `from` holding code: skips whitespace and comments.
function nextCodeOffset(source: string, from: number, comments: Comment[]): number {
  let index = from;
  while (index < source.length) {
    const comment = commentAt(comments, index);
    if (comment) index = comment.end;
    else if (WHITESPACE.test(source[index])) index += 1;
    else return index;
  }
  return index;
}

function targetKey(target: ProbeTarget): string {
  const node = target.form === 'loop-bindings' ? target.block : target.node;
  return `${target.form}:${node.start}:${node.end}`;
}

function spanLength(target: ProbeTarget): number {
  const node = target.form === 'loop-bindings' ? target.block : target.node;
  return node.end - node.start;
}

/**
 * Second argument of the member helpers: a property key as source, or, for
 * `#private`, a reader arrow, which keeps working where the member was.
 */
function memberKey(member: AstNode, source: string): string {
  const property = member.property as AstNode;
  if (property.type === 'PrivateIdentifier') return `(object) => object.#${property.name as string}`;
  if (member.computed === true) return source.slice(property.start, property.end);
  return JSON.stringify(property.name);
}

// Text inserted at the start of a line (a helper call around code that begins
// the line) has no mapping, and Node maps a stack frame there to the previous
// line. Give it the position of the line's first mapped character.
function mapInsertedLineStarts(map: DecodedSourceMap): void {
  for (const segments of map.mappings) {
    const first = segments[0];
    if (first && first.length !== 1 && first[0] > 0) segments.unshift([0, first[1], first[2], first[3]]);
  }
}

// { const enteredAt = enter(); let n = 0; for (…) { if (++n > LIMIT || tripped[0] !== 0) trip(line, enteredAt, n); … } }
// — a branch a normal run never takes (runtime/loop-guard.ts explains why that
// matters). The block keeps the variables per run of the loop; labels stay on
// the loop so `continue label` still works. Inner loops go first, so their
// wrappers nest inside outer ones.
function guardLoops(magic: MagicString, index: AstIndex, names: ProbeNames, guard: InstrumentLoopGuard, positionOf: (offset: number) => Position): void {
  const loops = [...index.loops].sort((a, b) => a.end - a.start - (b.end - b.start));
  loops.forEach((loop, position) => {
    const enteredAt = `${names.loopState}${position}`;
    const count = `${enteredAt}_n`;
    const line = positionOf(loop.start).line;
    const conditions = [
      ...(guard.iterations === undefined ? [] : [`++${count} > ${guard.iterations}`]),
      ...(guard.time ? [`${names.loopTripped}[0] !== 0`] : []),
    ];
    const check = `if (${conditions.join(' || ')}) ${names.loopTrip}(${line}, ${enteredAt}, ${count});`;
    const body = loop.body as AstNode;
    if (body.type === 'BlockStatement') {
      magic.appendLeft(body.start + 1, ` ${check}`);
    } else {
      magic.prependRight(body.start, `{ ${check} `);
      magic.appendLeft(body.end, ' }');
    }
    let statement = loop;
    for (let link = index.parentOf.get(statement); link?.parent.type === 'LabeledStatement'; link = index.parentOf.get(statement)) statement = link.parent;
    magic.prependRight(statement.start, `{ const ${enteredAt} = ${names.loopEnter}(); let ${count} = 0; `);
    magic.appendLeft(statement.end, ' }');
  });
}

/** Wrappers that leave no trace in the JavaScript V8 runs: parentheses and TypeScript-only syntax. */
const TRANSPARENT_WRAPPERS = new Set(['ParenthesizedExpression', 'TSAsExpression', 'TSSatisfiesExpression', 'TSNonNullExpression', 'TSTypeAssertion']);

/** True when V8 prints this expression in an error: what is called, constructed, tagged or iterated. */
function isNamedInErrors(node: AstNode, index: AstIndex): boolean {
  let link = index.parentOf.get(node);
  while (link && TRANSPARENT_WRAPPERS.has(link.parent.type)) link = index.parentOf.get(link.parent);
  if (!link) return false;
  const { parent, key } = link;
  switch (parent.type) {
    case 'CallExpression':
    case 'NewExpression':
      return key === 'callee';
    case 'TaggedTemplateExpression':
      return key === 'tag';
    case 'ForOfStatement':
      return key === 'right';
    case 'SpreadElement':
      return true;
    case 'YieldExpression':
      return parent.delegate === true;
    case 'VariableDeclarator':
      return key === 'init' && (parent.id as AstNode).type === 'ArrayPattern';
    case 'AssignmentExpression':
      return key === 'right' && (parent.left as AstNode).type === 'ArrayPattern';
    default:
      return false;
  }
}

const sourceText = (source: string, node: AstNode): string => source.slice(node.start, node.end).replace(/\s+/g, ' ');

/** What a probe's helper stands for in V8's error messages, if it ends up where V8 prints it. */
function standsFor(target: ProbeTarget, source: string, index: AstIndex): ProbeSite['standsFor'] {
  switch (target.form) {
    case 'wrap':
      return isNamedInErrors(target.node, index) ? { helper: 'probe', text: sourceText(source, target.node) } : undefined;
    case 'member-callee':
      return { helper: 'member', text: sourceText(source, target.node) };
    case 'chain-link':
      return target.next.type === 'CallExpression' ? { helper: 'chainLink', text: sourceText(source, target.node) } : undefined;
    case 'console-call':
      return isNamedInErrors(target.node, index) ? { helper: 'console', text: sourceText(source, target.node.callee as AstNode) } : undefined;
    default:
      return undefined;
  }
}

function isNewCallee(node: AstNode, index: AstIndex): boolean {
  const link = index.parentOf.get(node);
  return link?.parent.type === 'NewExpression' && link.key === 'callee';
}

export function instrument(source: string, options: InstrumentOptions): InstrumentResult {
  // Semantic errors (a const declared twice) would otherwise surface only in
  // oxc-transform, with positions in the instrumented code.
  const parsed = parseSync(options.filename, source, { lang: langFor(options.filename), sourceType: 'module', showSemanticErrors: true });
  const lines = createLineTable(source);
  const { positionOf } = lines;
  if (parsed.errors.length > 0) {
    const [error] = parsed.errors;
    // The last label is the offending spot (for a redeclaration, the second declaration).
    const position = positionOf(error.labels.at(-1)?.start ?? 0);
    const hint = tsxHint(source.split('\n')[position.line - 1] ?? '');
    throw new InstrumentSyntaxError(hint ? `${error.message} Hint: ${hint}.` : error.message, position);
  }

  const program = parsed.program as unknown as AstNode;
  const names = chooseProbeNames(source);
  const comments = parsed.comments as Comment[];
  const index = indexAst(program);
  const diagnostics: InstrumentDiagnostic[] = [];
  const planned: PlannedProbe[] = [];
  const plannedKeys = new Set<string>();

  const plan = (probe: PlannedProbe): void => {
    const key = targetKey(probe.target);
    if (plannedKeys.has(key)) return;
    plannedKeys.add(key);
    planned.push(probe);
  };

  // console.<level>(…) in the tab code is a probe at the call's line. Output a
  // library prints on its own is caught at run time and stays unattributed.
  const consoleCalls = new Set<AstNode>();
  const consoleCallees = new Set<AstNode>();
  for (const call of index.calls) {
    const level = consoleCallLevel(call);
    if (!level) continue;
    consoleCalls.add(call);
    consoleCallees.add(call.callee as AstNode);
    plan({ kind: 'console', line: positionOf(call.start).line, target: { form: 'console-call', node: call, level } });
  }

  // Magic comments and logpoints; a probe on the console method itself would
  // collide with the console rewrite.
  // Links of optional chains already split for a probe; rewriting one twice would clash.
  const splitChainLinks = new Set<AstNode>();
  const planUserProbe = (probe: PlannedProbe): void => {
    if (probe.target.form === 'unsupported') {
      diagnostics.push({ line: probe.line, message: probe.target.message });
      return;
    }
    // A magic comment and a logpoint on the same node are one probe, as in plan().
    if (plannedKeys.has(targetKey(probe.target))) return;
    if (probe.target.form === 'chain-link') {
      const links = [...probe.target.links, probe.target.node];
      if (links.some((link) => splitChainLinks.has(link))) {
        diagnostics.push({ line: probe.line, message: 'an optional chain can hold one magic comment; this one is skipped' });
        return;
      }
      for (const link of links) splitChainLinks.add(link);
    }
    if (probe.target.form === 'member-callee' && consoleCallees.has(probe.target.node)) {
      diagnostics.push({ line: probe.line, message: 'a console method cannot be probed; probe its arguments instead' });
      return;
    }
    plan(probe);
  };

  // A probe at a code position: `{` opening an if/loop body, else the expression ending there.
  const targetAt = (codeOffset: number): ProbeTarget | undefined =>
    source[codeOffset] === '{' ? blockFormTarget(codeOffset, index) : expressionEndingAt(codeOffset + 1, index);

  for (const comment of comments) {
    const line = positionOf(comment.start).line;
    if (comment.type === 'Block' && comment.value === BLOCK_MAGIC) {
      const following = nextCodeOffset(source, comment.end, comments);
      const target = source[following] === '{'
        ? blockFormTarget(following, index)
        : expressionEndingAt(previousCodeOffset(source, comment.start, comments, false) + 1, index);
      if (target) planUserProbe({ kind: 'magic-comment', line, target });
      else diagnostics.push({ line, message: 'magic comment does not follow an expression' });
    } else if (comment.type === 'Line') {
      const match = LINE_MAGIC.exec(comment.value);
      if (!match) continue;
      // `if (x) { //?` points at the brace, like a logpoint on that line.
      const target = targetAt(previousCodeOffset(source, comment.start, comments, true));
      if (target) planUserProbe({ kind: 'magic-comment', line, target, transform: match[1] });
      else diagnostics.push({ line, message: 'magic comment does not follow an expression' });
    }
  }

  for (const line of options.logpoints ?? []) {
    if (line < 1 || line > lines.lineCount) continue;
    const codeOffset = previousCodeOffset(source, lines.lineEnd(line), comments, true);
    const target = codeOffset >= 0 && positionOf(codeOffset).line === line ? targetAt(codeOffset) : undefined;
    if (target) planUserProbe({ kind: 'logpoint', line, target });
    else diagnostics.push({ line, message: 'logpoint line has no expression to show' });
  }

  for (const statement of program.body as AstNode[]) {
    if (statement.type !== 'ExpressionStatement') continue;
    if (typeof statement.directive === 'string' && KNOWN_DIRECTIVES.has(statement.directive)) continue;
    const expression = statement.expression as AstNode;
    // A top-level console call already shows its output; its `undefined` result is noise.
    if (consoleCalls.has(expression)) continue;
    plan({ kind: 'auto-log', line: positionOf(expression.end).line, target: { form: 'wrap', node: expression } });
  }

  const probes: ProbeSite[] = [];
  const magic = new MagicString(source);
  const ordered = planned.map((probe, position) => ({ probe, id: position + 1 }));
  for (const { probe, id } of ordered) {
    const node = probe.target.form === 'loop-bindings' ? probe.target.block : probe.target.node;
    const level = probe.target.form === 'console-call' ? probe.target.level : undefined;
    const standIn = standsFor(probe.target, source, index);
    probes.push({
      id,
      kind: probe.kind,
      line: probe.line,
      start: positionOf(node.start),
      end: positionOf(node.end),
      ...(level ? { level } : {}),
      ...(standIn ? { standsFor: standIn } : {}),
    });
  }

  // Inner probes first: prependRight/appendLeft then nest outer probes around them.
  for (const { probe, id } of [...ordered].sort((a, b) => spanLength(a.probe.target) - spanLength(b.probe.target))) {
    const { target } = probe;
    if (target.form === 'wrap') {
      const parenthesize = isNewCallee(target.node, index);
      magic.prependRight(target.node.start, `${parenthesize ? '(' : ''}${names.probe}(${id}, (`);
      const transform = probe.transform ? `, ($) => (${probe.transform})` : '';
      magic.appendLeft(target.node.end, `)${transform})${parenthesize ? ')' : ''}`);
    } else if (target.form === 'member-callee') {
      const object = target.node.object as AstNode;
      const property = target.node.property as AstNode;
      if (object.type === 'Super') {
        // `super` is not a value; an arrow reads the member and keeps super and this.
        magic.prependRight(target.node.start, `${names.probeMember}(${id}, this, () => `);
        magic.appendLeft(target.node.end, ')');
      } else if (target.node.computed === true) {
        magic.prependRight(target.node.start, `${names.probeMember}(${id}, `);
        magic.overwrite(object.end, property.start, ', ');
        magic.overwrite(property.end, target.node.end, ')');
      } else {
        magic.prependRight(target.node.start, `${names.probeMember}(${id}, `);
        magic.overwrite(object.end, target.node.end, `, ${memberKey(target.node, source)})`);
      }
    } else if (target.form === 'chain-link') {
      // user?.profile.name /*?*/ .length →
      //   __cr_chainLink(id, __cr_chainStep(user, "profile", "user?.profile", false), "name", "user?.profile.name", false, false)?.length
      // Each helper returns undefined to carry a short circuit on, and the
      // link after the probe becomes optional to honour it.
      const chainStart = target.node.start;
      const steps = [...target.links, target.node];
      const nextOf = (position: number): AstNode => steps[position + 1] ?? target.next;
      const label = (link: AstNode): string => JSON.stringify(source.slice(link.start, link.end));
      target.links.forEach((link, position) => {
        magic.prependRight(chainStart, `${names.chainStep}(`);
        const nextOptional = nextOf(position).optional === true;
        magic.overwrite((link.object as AstNode).end, link.end, `, ${memberKey(link, source)}, ${label(link)}, ${nextOptional})`);
      });
      const { node, next } = target;
      magic.prependRight(chainStart, `${names.probeChainLink}(${id}, `);
      const nextIsCall = next.type === 'CallExpression';
      magic.overwrite((node.object as AstNode).end, node.end, `, ${memberKey(node, source)}, ${label(node)}, ${next.optional === true}, ${nextIsCall})`);
      if (next.optional !== true) {
        const token = nextCodeOffset(source, node.end, comments);
        magic.prependRight(token, source[token] === '.' ? '?' : '?.');
      }
    } else if (target.form === 'console-call') {
      // console.log(a, b) → __cr_console(id, 'log', a, b)
      const callee = target.node.callee as AstNode;
      const openParen = nextCodeOffset(source, callee.end, comments);
      const hasArguments = (target.node.arguments as AstNode[]).length > 0;
      magic.overwrite(callee.start, callee.end, names.probeConsole, { contentOnly: true });
      magic.appendLeft(openParen + 1, `${id}, ${JSON.stringify(target.level)}${hasArguments ? ', ' : ''}`);
    } else if (target.form === 'loop-bindings') {
      const bindings = loopBindingsExpression(target.loop);
      if (bindings === undefined) {
        diagnostics.push({ line: probe.line, message: 'loop declares no variables to show' });
        continue;
      }
      magic.appendLeft(target.block.start + 1, `${names.probe}(${id}, (${bindings}));`);
    }
  }

  const { loopGuard } = options;
  if (loopGuard && (loopGuard.time || loopGuard.iterations !== undefined)) guardLoops(magic, index, names, loopGuard, positionOf);

  // The prelude shares line 1 with the tab code, so its line numbers stay unchanged.
  const runtimeNames = [
    `probe: ${names.probe}`,
    `probeMember: ${names.probeMember}`,
    `probeChainLink: ${names.probeChainLink}`,
    `chainStep: ${names.chainStep}`,
    `probeConsole: ${names.probeConsole}`,
  ];
  const prelude = [`const { ${runtimeNames.join(', ')} } = globalThis.${options.runtimeGlobal};`];
  if (loopGuard) {
    prelude.push(`const { tripped: ${names.loopTripped}, enter: ${names.loopEnter}, trip: ${names.loopTrip} } = globalThis.${loopGuard.runtimeGlobal};`);
  }
  if (options.provideRequire && !topLevelBindings(program).has('require')) {
    prelude.push("const require = globalThis.process.getBuiltinModule('node:module').createRequire(import.meta.url);");
  }
  magic.prepend(`${prelude.join(' ')} `);
  const sourceName = path.basename(options.filename);
  const instrumentedMap = magic.generateDecodedMap({ source: sourceName, hires: true, includeContent: true });
  mapInsertedLineStarts(instrumentedMap);
  const compiled = compileModule(options.filename, magic.toString());
  const map = remapping([compiled.map as SourceMapInput, { version: 3, ...instrumentedMap } as SourceMapInput], () => null);
  const inlineMap = Buffer.from(JSON.stringify(map)).toString('base64');
  return {
    code: `${compiled.code}\n//# sourceMappingURL=data:application/json;charset=utf-8;base64,${inlineMap}\n`,
    probes,
    diagnostics,
    imports: importSites(parsed.module, source, positionOf),
  };
}

/** The string a literal spells, for `import('pkg')`; undefined for anything computed. */
const STRING_LITERAL = /^(['"`])([^'"`$\\]*)\1$/;

function importSites(module: EcmaScriptModule, source: string, positionOf: (offset: number) => Position): ImportSite[] {
  const sites: ImportSite[] = [];
  for (const declaration of module.staticImports) {
    sites.push({ specifier: declaration.moduleRequest.value, line: positionOf(declaration.start).line });
  }
  for (const declaration of module.staticExports) {
    for (const entry of declaration.entries) {
      if (entry.moduleRequest) sites.push({ specifier: entry.moduleRequest.value, line: positionOf(declaration.start).line });
    }
  }
  for (const call of module.dynamicImports) {
    const literal = STRING_LITERAL.exec(source.slice(call.moduleRequest.start, call.moduleRequest.end).trim());
    if (literal?.[2] !== undefined) sites.push({ specifier: literal[2], line: positionOf(call.start).line });
  }
  return sites.sort((left, right) => left.line - right.line);
}
