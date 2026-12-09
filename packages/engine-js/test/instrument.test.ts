import { afterEach, describe, expect, it } from 'vitest';

import { MAX_RECORDS_PER_PROBE, MAX_RECORDS_PER_RUN } from '../src/runtime/probes.ts';
import { createTabFixture, runInWorker } from './helpers/tab-fixture.ts';
import type { RunReport, TabFixture } from './helpers/tab-fixture.ts';

let fixture: TabFixture | undefined;

afterEach(() => {
  fixture?.cleanup();
  fixture = undefined;
});

function run(lines: string[], logpoints?: number[]): Promise<RunReport> {
  fixture = createTabFixture('none');
  return runInWorker({
    workingDirectory: fixture.workingDirectory,
    packageStoreDirectory: fixture.packageStoreDirectory,
    source: lines.join('\n'),
    logpoints,
  });
}

/** Entry values in run order, as [line, value] pairs; line is null for unattributed output. */
function entries(report: RunReport): Array<[number | null, unknown]> {
  const lineOf = new Map(report.probes.map((probe) => [probe.id, probe.line]));
  return report.records.map((record) => [record.probeId === null ? null : (lineOf.get(record.probeId) as number), record.value]);
}

/** Console entries in run order, as [line, level, args] triples. */
function consoleEntries(report: RunReport): Array<[number | null, string | undefined, unknown]> {
  const lineOf = new Map(report.probes.map((probe) => [probe.id, probe.line]));
  return report.records
    .filter((record) => record.level !== undefined)
    .map((record) => [record.probeId === null ? null : (lineOf.get(record.probeId) as number), record.level, record.value]);
}

const fn = (name: string) => ({ kind: 'function', name });
const UNDEFINED = { kind: 'undefined' };

describe('probe semantics: magic comments', () => {
  it('should show a probed method callee and keep this for the call', async () => {
    const report = await run([
      'const counter = { step: 2, next(value: number) { return value + this.step; } };',
      'export const result = counter.next /*?*/ (40);',
    ]);
    expect(report).toMatchObject({ status: 'ok', result: 42 });
    expect(entries(report)).toEqual([[2, fn('next')]]);
  });

  it('should keep this for a computed callee', async () => {
    const report = await run([
      "const counter = { step: 2, next(value: number) { return value + this.step; } };",
      "export const result = counter['next'] /*?*/ (40);",
    ]);
    expect(report).toMatchObject({ status: 'ok', result: 42 });
    expect(entries(report)).toEqual([[2, fn('next')]]);
  });

  it('should show a call in the middle of a chain', async () => {
    const report = await run(["export const result = '  hi  '.trim() /*?*/ .toUpperCase();"]);
    expect(report).toMatchObject({ status: 'ok', result: 'HI' });
    expect(entries(report)).toEqual([[1, 'hi']]);
  });

  it('should show optional chaining without throwing on null', async () => {
    const report = await run([
      'const missing = null as { name: string } | null;',
      "const present = { name: 'Ann' } as { name: string } | null;",
      'missing?.name /*?*/',
      'present?.name /*?*/',
    ]);
    expect(report).toMatchObject({ status: 'ok' });
    expect(entries(report)).toEqual([[3, UNDEFINED], [4, 'Ann']]);
  });

  it('should show a new expression', async () => {
    const report = await run(['class Point { constructor(public x = 1) {} }', 'export const result = new Point(3) /*?*/;']);
    expect(entries(report)).toEqual([[2, { x: 3 }]]);
  });

  it('should show an awaited value at top level', async () => {
    const report = await run(['await Promise.resolve(5) //?']);
    expect(entries(report)).toEqual([[1, 5]]);
  });

  it('should apply a $ expression to the value', async () => {
    const report = await run([
      "const users = [{ name: 'a' }, { name: 'b' }]",
      'users //? $.map((user: { name: string }) => user.name)',
    ]);
    expect(entries(report)).toEqual([[2, ['a', 'b']]]);
  });

  it('should show the condition of an if for a block comment', async () => {
    const report = await run(['const n = 5', 'if (n > 1) /*?*/ {', '  n', '}']);
    expect(entries(report)).toEqual([[2, true]]);
  });

  it('should show the loop variable on each for-of iteration', async () => {
    const report = await run(['for (const value of [1, 2, 3]) /*?*/ {', '}']);
    expect(entries(report)).toEqual([[1, 1], [1, 2], [1, 3]]);
  });

  it('should show the counter on each classic for iteration', async () => {
    const report = await run(['for (let i = 0; i < 3; i++) /*?*/ {', '}']);
    expect(entries(report)).toEqual([[1, 0], [1, 1], [1, 2]]);
  });

  it('should show destructured bindings of a for-of as an object', async () => {
    const report = await run(['for (const [key, value] of Object.entries({ a: 1 })) /*?*/ {', '}']);
    expect(entries(report)).toEqual([[1, { key: 'a', value: 1 }]]);
  });

  it('should show the assigned value of a destructuring declaration', async () => {
    const report = await run(['const point = { x: 1, y: 2 }', 'const { x, y } = point //?', 'export const result = x + y']);
    expect(report).toMatchObject({ status: 'ok', result: 3 });
    expect(entries(report)).toEqual([[2, { x: 1, y: 2 }]]);
  });

  it('should keep exports working with a magic comment', async () => {
    const report = await run(['export const result = 6 * 7 //?']);
    expect(report).toMatchObject({ status: 'ok', result: 42 });
    expect(entries(report)).toEqual([[1, 42]]);
  });

  it('should show a tagged template and keep this for a member tag', async () => {
    const report = await run([
      "const tag = (strings: TemplateStringsArray, ...values: number[]) => strings.raw.join('|') + values.join(',')",
      'tag`a${1}b${2}` //?',
      "const fmt = { sep: '-', tag(strings: TemplateStringsArray) { return strings.join(this.sep); } }",
      'export const result = fmt.tag /*?*/ `a${0}b`',
    ]);
    expect(report).toMatchObject({ status: 'ok', result: 'a-b' });
    expect(entries(report)).toEqual([[2, 'a|b|1,2'], [4, fn('tag')]]);
  });

  it('should show a multiline expression on the line of its comment', async () => {
    const report = await run(['const list = [', '  1,', '  2,', '] //?']);
    expect(entries(report)).toEqual([[4, [1, 2]]]);
  });

  it('should probe through a TypeScript assertion', async () => {
    const report = await run(['const width = (40 as number) + 2 //?']);
    expect(entries(report)).toEqual([[1, 42]]);
  });

  it('should record every call of a probed line inside a function', async () => {
    const report = await run(['function square(n: number) {', '  return n * n //?', '}', 'square(2)', 'square(3)']);
    expect(entries(report)).toEqual([[2, 4], [4, 4], [2, 9], [5, 9]]);
  });

  it('should probe the body of an arrow function, not the function itself', async () => {
    const report = await run(['[1, 2, 3].map((x) => x * 2 /*?*/)']);
    expect(entries(report)).toEqual([[1, 2], [1, 4], [1, 6], [1, [2, 4, 6]]]);
  });

  it('should report a magic comment that follows no expression', async () => {
    const report = await run(['let x //?']);
    expect(report).toMatchObject({ status: 'ok', diagnostics: [{ line: 1 }] });
    expect(entries(report)).toEqual([]);
  });
});

describe('probe semantics: optional chains, super and private names', () => {
  it('should skip an optional method call on null and keep this on an object', async () => {
    const report = await run([
      'const missing = null as { next(): number } | null;',
      'const counter = { step: 2, next() { return this.step; } } as { step: number; next(): number } | null;',
      'const skipped = missing?.next /*?*/ ();',
      'export const result = counter?.next /*?*/ ();',
    ]);
    expect(report).toMatchObject({ status: 'ok', result: 2 });
    expect(entries(report)).toEqual([[3, UNDEFINED], [4, fn('next')]]);
  });

  it('should keep the short circuit of an optional chain probed in the middle', async () => {
    const report = await run([
      'const missing = null as { name: string } | null;',
      "const present = { name: 'Ann' } as { name: string } | null;",
      'const skipped = missing?.name /*?*/ .length;',
      'export const result = present?.name /*?*/ .length;',
    ]);
    expect(report).toMatchObject({ status: 'ok', result: 3 });
    expect(entries(report)).toEqual([[3, UNDEFINED], [4, 'Ann']]);
  });

  it('should still throw when an optional method is missing on a real object', async () => {
    const report = await run(['const holder = {} as { run?: () => number } | null;', 'holder?.run /*?*/ ()']);
    expect(report).toMatchObject({ status: 'error', kind: 'runtime', name: 'TypeError', message: 'holder?.run is not a function', line: 2 });
  });

  it('should still throw when the chain reads through a real undefined', async () => {
    const report = await run(['const holder = {} as { inner?: { name: string } } | null;', 'holder?.inner /*?*/ .name']);
    expect(report).toMatchObject({ status: 'error', kind: 'runtime', name: 'TypeError', message: "Cannot read properties of undefined (reading 'name')", line: 2 });
  });

  it('should probe a link after an earlier optional link without breaking the chain', async () => {
    const report = await run([
      'const user = null as { profile: { name: string } } | null;',
      "const other = { profile: { name: 'ann' } } as { profile: { name: string } } | null;",
      'const skipped = user?.profile.name /*?*/ .toUpperCase();',
      'export const result = other?.profile.name /*?*/ .toUpperCase();',
    ]);
    expect(report).toMatchObject({ status: 'ok', result: 'ANN' });
    expect(entries(report)).toEqual([[3, UNDEFINED], [4, 'ann']]);
  });

  it('should still throw when a link after the first optional one reads through a real undefined', async () => {
    const report = await run(['const user = {} as { profile?: { name: string } } | null;', 'user?.profile.name /*?*/ .length']);
    expect(report).toMatchObject({ status: 'error', kind: 'runtime', name: 'TypeError', message: "Cannot read properties of undefined (reading 'name')", line: 2 });
  });

  it('should probe the base of an optional chain together with a link inside it', async () => {
    const report = await run([
      "const box = { item: { name: 'pen' } } as { item: { name: string } } | null;",
      'export const result = box /*?*/ ?.item /*?*/ .name;',
    ]);
    expect(report).toMatchObject({ status: 'ok', result: 'pen' });
    expect(entries(report)).toEqual([[2, { item: { name: 'pen' } }], [2, { name: 'pen' }]]);
  });

  it('should keep only the first of two probes inside one optional chain and report the second', async () => {
    const report = await run([
      "const box = { item: { name: 'pen' } } as { item: { name: string } } | null;",
      'export const result = box?.item /*?*/ .name /*?*/ .length;',
    ]);
    expect(report).toMatchObject({ status: 'ok', result: 3, diagnostics: [{ line: 2 }] });
    expect(entries(report)).toEqual([[2, { name: 'pen' }]]);
  });

  it('should take a logpoint and a magic comment on the same chain link as one probe', async () => {
    const report = await run(
      [
        "const box = { item: { name: 'pen' } } as { item: { name: string } } | null;",
        'export const result = box?.item /*?*/',
        '  .name;',
      ],
      [2],
    );
    expect(report).toMatchObject({ status: 'ok', result: 'pen', diagnostics: [] });
    expect(entries(report)).toEqual([[2, { name: 'pen' }]]);
  });

  it('should report a probe on a call in the middle of an optional chain and run the code unchanged', async () => {
    const report = await run([
      'const box = { list() { return [1, 2]; } } as { list(): number[] } | null;',
      'export const result = box?.list() /*?*/ .length;',
    ]);
    expect(report).toMatchObject({ status: 'ok', result: 2, diagnostics: [{ line: 2 }] });
    expect(entries(report)).toEqual([]);
  });

  it('should show a super method and call it with this', async () => {
    const report = await run([
      "class Base { name = 'base'; greet() { return `hi ${this.name}`; } }",
      "class Child extends Base { name = 'child'; greet() { return super.greet /*?*/ (); } }",
      'export const result = new Child().greet();',
    ]);
    expect(report).toMatchObject({ status: 'ok', result: 'hi child' });
    expect(entries(report)).toEqual([[2, fn('greet')]]);
  });

  it('should show a private method rather than a public field of the same name', async () => {
    const report = await run([
      'class Counter {',
      '  step = 2;',
      "  next = () => 'public';",
      '  #next() { return this.step * 10; }',
      '  run() { return this.#next /*?*/ (); }',
      '}',
      'export const result = new Counter().run();',
    ]);
    expect(report).toMatchObject({ status: 'ok', result: 20 });
    expect(entries(report)).toEqual([[5, fn('#next')]]);
  });

  it('should show the condition of an if for a line comment after its brace', async () => {
    const report = await run(['const n = 5', 'if (n > 1) { //?', '  n', '}']);
    expect(entries(report)).toEqual([[2, true]]);
  });

  it('should show the loop variable for a line comment after a for-of brace', async () => {
    const report = await run(['for (const item of [1, 2]) { //?', '  item', '}']);
    expect(entries(report)).toEqual([[1, 1], [1, 2]]);
  });
});

describe('probe semantics: auto log', () => {
  it('should show a string typed as the first statement, which JS would read as a directive', async () => {
    const report = await run(["'hello'"]);
    expect(entries(report)).toEqual([[1, 'hello']]);
  });

  it('should not show a real directive such as use strict', async () => {
    const report = await run(["'use strict'", '1 + 1']);
    expect(entries(report)).toEqual([[2, 2]]);
  });

  it('should show top-level expressions including calls, without semicolons', async () => {
    const report = await run(['1 + 2', 'const double = (n: number) => n * 2', 'double(4)']);
    expect(entries(report)).toEqual([[1, 3], [3, 8]]);
  });

  it('should show a multiline expression on its last line', async () => {
    const report = await run(['[', '  1,', '  2,', '].map((n) => n * 10)']);
    expect(entries(report)).toEqual([[4, [10, 20]]]);
  });

  it('should show the last value of a comma expression', async () => {
    const report = await run(['let counter = 0', 'counter++, counter++, counter']);
    expect(entries(report)).toEqual([[2, 2]]);
  });
});

describe('probe semantics: logpoints', () => {
  it('should record a logpoint on every pass and show the value assigned on a declaration line', async () => {
    const report = await run(['let total = 0', 'for (const n of [1, 2, 3]) {', '  total += n', '}'], [1, 3]);
    expect(entries(report)).toEqual([[1, 0], [3, 1], [3, 3], [3, 6]]);
  });
});

describe('positions and source maps', () => {
  it('should report UTF-16 columns that match the editor', async () => {
    const report = await run(["const s = 'привет 🙂'; s.length //?"]);
    expect(entries(report)).toEqual([[1, 9]]);
    expect(report.probes[0]).toMatchObject({ start: { line: 1, column: 23 }, end: { line: 1, column: 31 } });
  });

  it('should map an error stack to the original line', async () => {
    const report = await run(['const fail = () => {', "  throw new Error('boom')", '}', 'fail()']);
    expect(report).toMatchObject({ status: 'error', message: 'boom' });
    expect(report.status === 'error' ? report.stack : '').toMatch(/__entry__\.tsx:2:\d+/);
  });

  it('should report a syntax error with its position', async () => {
    const report = await run(['const ok = 1', 'const = 5']);
    expect(report).toMatchObject({ status: 'error', kind: 'syntax', name: 'SyntaxError' });
  });
});

describe('run model', () => {
  it('should keep recording from timers after the main pass until the worker exits on its own', async () => {
    const report = await run(['1 + 1', "const timer = setTimeout(() => { 'late' //?", '}, 50)']);
    expect(report).toMatchObject({ status: 'ok' });
    expect(entries(report)).toEqual([[1, 2], [2, 'late']]);
  });

  it('should keep entries recorded right before an uncaught error in a timer', async () => {
    const report = await run(['const timer = setTimeout(() => {', "  'before' //?", "  throw new Error('boom')", '}, 10)']);
    expect(report).toMatchObject({ status: 'error', message: 'boom' });
    expect(entries(report)).toEqual([[2, 'before']]);
  });
});

describe('console output', () => {
  it('should show a console call on its own line with all its arguments', async () => {
    const report = await run(['const name = "Ann"', "console.log('hi', name, 1 + 1)"]);
    expect(consoleEntries(report)).toEqual([[2, 'log', ['hi', 'Ann', 2]]]);
    expect(entries(report)).toEqual([[2, ['hi', 'Ann', 2]]]);
  });

  it('should keep the level of warn, error, info and debug', async () => {
    const report = await run(["console.warn('w')", "console.error('e')", "console.info('i')", "console.debug('d')"]);
    expect(consoleEntries(report)).toEqual([[1, 'warn', ['w']], [2, 'error', ['e']], [3, 'info', ['i']], [4, 'debug', ['d']]]);
  });

  it('should put a multiline console call on the line where it starts', async () => {
    const report = await run(['console.log(', "  'a',", "  'b',", ')']);
    expect(consoleEntries(report)).toEqual([[1, 'log', ['a', 'b']]]);
  });

  it('should record every call of a console line inside a function', async () => {
    const report = await run(['function greet(who: string) {', '  console.log(who)', '}', "greet('a')", "greet('b')"]);
    expect(consoleEntries(report)).toEqual([[2, 'log', ['a']], [2, 'log', ['b']]]);
  });

  it('should record console output from a timer after the main pass', async () => {
    const report = await run(["const timer = setTimeout(() => console.log('late'), 30)"]);
    expect(consoleEntries(report)).toEqual([[1, 'log', ['late']]]);
  });

  it('should record console output after a top-level await', async () => {
    const report = await run(['await new Promise((resolve) => setTimeout(resolve, 20))', "console.log('done')"]);
    expect(consoleEntries(report)).toEqual([[2, 'log', ['done']]]);
  });

  it('should keep probes inside console arguments working', async () => {
    const report = await run(['console.log([1, 2].map((x) => x * 3 /*?*/))']);
    expect(entries(report)).toEqual([[1, 3], [1, 6], [1, [[3, 6]]]]);
  });

  it('should leave console output of a library unattributed', async () => {
    const report = await run(["import noisy from 'noisy-pkg'", 'noisy()']);
    expect(consoleEntries(report)).toEqual([[null, 'warn', ['from library']]]);
  });

  it('should refuse a magic comment on the console method itself', async () => {
    const report = await run(["console.log /*?*/ ('x')"]);
    expect(report).toMatchObject({ status: 'ok', diagnostics: [{ line: 1 }] });
    expect(consoleEntries(report)).toEqual([[1, 'log', ['x']]]);
  });
});

describe('errors', () => {
  it('should report a syntax error with its line and column, without running', async () => {
    const report = await run(['1 + 1', 'const a =']);
    expect(report).toMatchObject({ status: 'error', kind: 'syntax', name: 'SyntaxError', line: 2 });
    expect(report.records).toEqual([]);
  });

  it('should suggest <T,> when a generic arrow function reads as JSX', async () => {
    const report = await run(['const id = <T>(x: T) => x']);
    expect(report).toMatchObject({ status: 'error', kind: 'syntax' });
    expect(report.status === 'error' ? report.message : '').toContain('<T,>(…) =>');
  });

  it('should suggest `as` when a type assertion reads as JSX', async () => {
    const report = await run(['declare const value: unknown', 'const n = <number>value']);
    expect(report).toMatchObject({ status: 'error', kind: 'syntax', line: 2 });
    expect(report.status === 'error' ? report.message : '').toContain('value as number');
  });

  it('should report a redeclared const as a syntax error at the second declaration', async () => {
    const report = await run(['const a = 1', 'const b = 2', 'const a = 3']);
    expect(report).toMatchObject({ status: 'error', kind: 'syntax', line: 3, column: 6 });
  });

  it('should put a runtime error on the line that threw and keep earlier entries', async () => {
    const report = await run(['const x = 1', 'x', "throw new Error('boom')", 'x + 1']);
    expect(report).toMatchObject({ status: 'error', kind: 'runtime', message: 'boom', line: 3 });
    expect(entries(report)).toEqual([[2, 1]]);
  });

  it('should put an error thrown in a function on the line of the throw', async () => {
    const report = await run(['function fail() {', "  throw new TypeError('bad')", '}', 'fail()']);
    expect(report).toMatchObject({ kind: 'runtime', name: 'TypeError', line: 2 });
  });

  it('should put an error thrown inside a library on the tab line that called it', async () => {
    const report = await run(["import explode from 'throwing-pkg'", 'explode()']);
    expect(report).toMatchObject({ kind: 'runtime', name: 'RangeError', message: 'deep inside', line: 2 });
  });

  it('should report an unhandled rejection as an error on its line', async () => {
    const report = await run(['1', "Promise.reject(new Error('nope'))"]);
    expect(report).toMatchObject({ status: 'error', kind: 'runtime', message: 'nope', line: 2 });
  });
});

describe('record limits', () => {
  const totalDropped = (report: RunReport): number => report.dropped.reduce((sum, item) => sum + item.count, 0);

  it('should keep the first records of a flooding line and count the rest', async () => {
    const report = await run(['for (let i = 0; i < 1e6; i++) console.log(i)']);
    expect(report).toMatchObject({ status: 'ok' });
    expect(report.records).toHaveLength(MAX_RECORDS_PER_PROBE);
    expect(report.records[0]).toMatchObject({ value: [0] });
    expect(totalDropped(report)).toBe(1e6 - MAX_RECORDS_PER_PROBE);
  });

  it('should cap a whole run even when every line stays under its own limit', async () => {
    const perLine = 600;
    const lineCount = Math.ceil(MAX_RECORDS_PER_RUN / perLine) + 2;
    const source = Array.from({ length: lineCount }, (_, index) => `for (let i = 0; i < ${perLine}; i++) console.log(${index})`);
    const report = await run(source);
    expect(report.records).toHaveLength(MAX_RECORDS_PER_RUN);
    expect(totalDropped(report)).toBe(lineCount * perLine - MAX_RECORDS_PER_RUN);
  });

  it('should count dropped library output under the unattributed key', async () => {
    const report = await run(["import noisy from 'noisy-pkg'", `for (let i = 0; i < ${MAX_RECORDS_PER_PROBE + 5}; i++) noisy()`]);
    expect(report.dropped).toContainEqual({ probeId: null, count: 5 });
  });
});

describe('process output and names', () => {
  it('should turn stdout and stderr writes into unattributed entries', async () => {
    const report = await run(["process.stdout.write('out\\n')", "process.stderr.write('err')"]);
    expect(consoleEntries(report)).toEqual([[null, 'log', ['out']], [null, 'error', ['err']]]);
  });

  it('should catch stdout written by a library', async () => {
    const report = await run(["import chat from 'chatty-pkg'", 'chat()']);
    expect(consoleEntries(report)).toEqual([[null, 'log', ['from library stdout']]]);
  });

  it('should let the tab code declare its own require', async () => {
    const report = await run(['const require = (name: string) => `required ${name}`', "require('x')"]);
    expect(report).toMatchObject({ status: 'ok' });
    expect(entries(report)).toEqual([[2, 'required x']]);
  });

  it('should let the tab code use names that look like the probe runtime', async () => {
    const report = await run(['const __cr_probe = 5', '__cr_probe + 1']);
    expect(report).toMatchObject({ status: 'ok' });
    expect(entries(report)).toEqual([[2, 6]]);
  });
});
