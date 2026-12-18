import os from 'node:os';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import type { ValueNode } from '@iskorka/engine-protocol';
import type { ProbeRecord } from '@iskorka/engine-js/probes';
import type { ProbeSite } from '@iskorka/engine-js/instrument';
import type { RunExecution, RunExecutor } from '@iskorka/engine-js/run-executor';
import type { SerializedError, WorkerMessage } from '@iskorka/engine-js/worker-messages';

import { loadGleamCompiler } from '../src/compiler.ts';
import type { GleamCompiler } from '../src/compiler.ts';
import { createGleamExecutor } from '../src/executor.ts';
import { loadScriptParser } from '../src/script-parser.ts';
import { vendorPaths } from '../src/vendor.ts';

const RUN_WORKER_URL = new URL('../src/run-worker.ts', import.meta.url);

let compiler: GleamCompiler;
let executor: RunExecutor;

beforeAll(async () => {
  compiler = await loadGleamCompiler(vendorPaths);
  const parser = await loadScriptParser();
  executor = createGleamExecutor({ runWorkerUrl: RUN_WORKER_URL, parser, compile: async (module) => compiler.compile(module), vendor: vendorPaths });
});

afterAll(() => compiler.dispose());

interface Outcome {
  sites: ProbeSite[];
  records: ProbeRecord[];
  error?: SerializedError;
  diagnostics: Array<{ line: number; message: string }>;
}

/** A run to its end, as the host sees it: probe sites, records, an error. */
function run(source: string, logpoints?: number[]): { outcome: Promise<Outcome>; execution: RunExecution } {
  const execution = executor.start({ workingDirectory: os.tmpdir(), packageStoreDirectory: os.tmpdir(), source, ...(logpoints ? { logpoints } : {}) });
  const outcome = new Promise<Outcome>((resolve) => {
    const result: Outcome = { sites: [], records: [], diagnostics: [] };
    let done = false;
    const end = (): void => {
      if (done) return;
      done = true;
      execution.terminate();
      resolve(result);
    };
    execution.onMessage((message: WorkerMessage) => {
      if (message.type === 'instrumented') {
        result.sites = message.probes;
        result.diagnostics = message.diagnostics;
      } else if (message.type === 'records') result.records.push(...message.records);
      else if (message.type === 'failed') result.error = message.error;
      else if (message.type === 'idle') end();
    });
    execution.onExit(end);
  });
  return { outcome, execution };
}

/** Each record as its line and what it shows: a value's text, or console output. */
function entries({ sites, records }: Outcome): Array<[number | null, string]> {
  return records.map((record) => {
    const line = record.probeId === null ? null : (sites.find((site) => site.id === record.probeId)?.line ?? null);
    const text = (node: ValueNode): string => ('value' in node ? String(node.value) : node.kind);
    // Output shows its args, then the value echo hands over after its label.
    const shown = record.args
      ? `console: ${[...record.args, ...(record.value ? [record.value] : [])].map(text).join(' ')}`
      : `${record.value?.kind}: ${record.value && 'value' in record.value ? String(record.value.value) : ''}`;
    return [line, shown];
  });
}

describe('Gleam executor (JavaScript target)', () => {
  it('should show the values of top-level expressions on their lines, and not of lets', async () => {
    const outcome = await run('let x = 20\nx + 1\n"a" <> "b"').outcome;
    expect(outcome.error).toBeUndefined();
    expect(entries(outcome)).toEqual([
      [2, 'number: 21'],
      [3, 'string: ab'],
    ]);
  });

  // string.code_unit_size is new in gleam_stdlib 1.3.0.
  it('should run on the stdlib the app vendors, 1.3', async () => {
    const outcome = await run('import gleam/string\nstring.code_unit_size("é")').outcome;
    expect(outcome.error).toBeUndefined();
    expect(entries(outcome)).toEqual([[2, 'number: 1']]);
  });
  it("should put io.println's output on the line of the statement that printed, without its Nil", async () => {
    const outcome = await run('import gleam/io\nimport gleam/list\nio.println("hi")\nlist.each([1, 2], fn(n) { io.println("n") })\n3').outcome;
    expect(entries(outcome)).toEqual([
      [3, 'console: hi'],
      [4, 'console: n'],
      [4, 'console: n'],
      [4, 'undefined: '],
      [5, 'number: 3'],
    ]);
  });

  it('should show what echo shows on its own line, nested or not', async () => {
    const outcome = await run('fn double(x) {\n  echo x * 2 as "doubled"\n}\ndouble(4)').outcome;
    expect(entries(outcome)).toEqual([
      [2, 'console: doubled 8'],
      [4, 'number: 8'],
    ]);
  });

  it('should show a let with //? and a logpoint line', async () => {
    const outcome = await run('let x = 1 + 1 //?\nlet y = x * 10\ny', [2]).outcome;
    expect(entries(outcome)).toEqual([
      [1, 'number: 2'],
      [2, 'number: 20'],
      [3, 'number: 20'],
    ]);
  });

  it("should fail a run with the compiler's report on the tab's line", async () => {
    const outcome = await run('let a = 1\nfn f() { 1 }\nlet b = a + "x"').outcome;
    expect(outcome.error).toMatchObject({ kind: 'syntax', line: 3 });
    expect(outcome.error?.message).toContain('Type mismatch');
  });

  it("should fail a panic on its line, with Gleam's message", async () => {
    const outcome = await run('1\nlet x = 2\npanic as "stop here"\n4').outcome;
    expect(outcome.error).toMatchObject({ kind: 'runtime', name: 'panic', message: 'stop here', line: 3 });
    expect(entries(outcome)).toEqual([[1, 'number: 1']]);
  });

  it('should stop a run that never ends', async () => {
    const { outcome, execution } = run('fn forever(n) { forever(n + 1) }\nforever(0)');
    setTimeout(() => execution.terminate(), 300);
    const result = await outcome;
    expect(result.error).toBeUndefined();
  });
});

describe('Gleam values', () => {
  const SOURCE = [
    'import gleam/dict',
    'import gleam/list',
    'import gleam/option.{None}',
    'import gleam/set',
    'pub type User { User(name: String, age: Int) }',
    'pub type Shape { Circle(Float) }',
    '[1, 2, 3]',
    '#(1, "a")',
    'User("Ann", 3)',
    'Circle(1.5)',
    'Ok(1)',
    'None',
    'dict.from_list([#("a", 1)])',
    'set.from_list([1])',
    '<<1, 2>>',
    '<<1:size(3)>>',
    'True',
    'fn(a, b) { a + b }',
    'list.repeat(7, 150)',
  ].join('\n');

  it('should preview values as Gleam knows them, told apart by their classes', async () => {
    const outcome = await run(SOURCE).outcome;
    expect(outcome.error).toBeUndefined();
    const byLine = new Map(outcome.records.map((record) => [outcome.sites.find((site) => site.id === record.probeId)?.line, record.value]));
    expect(byLine.get(7)).toMatchObject({ kind: 'array', length: 3, items: [{ kind: 'number', value: '1' }, { kind: 'number', value: '2' }, { kind: 'number', value: '3' }] });
    expect(byLine.get(8)).toMatchObject({ kind: 'tuple', size: 2, items: [{ kind: 'number', value: '1' }, { kind: 'string', value: 'a' }] });
    expect(byLine.get(9)).toMatchObject({ kind: 'object', typeName: 'User', size: 2, properties: [{ key: 'name', value: { kind: 'string', value: 'Ann' } }, { key: 'age', value: { kind: 'number', value: '3' } }] });
    expect(byLine.get(10)).toMatchObject({ kind: 'object', typeName: 'Circle', properties: [{ key: '0', value: { kind: 'number', value: '1.5' } }] });
    expect(byLine.get(11)).toMatchObject({ kind: 'object', typeName: 'Ok', properties: [{ key: '0', value: { kind: 'number', value: '1' } }] });
    expect(byLine.get(12)).toMatchObject({ kind: 'object', typeName: 'None', size: 0 });
    expect(byLine.get(13)).toMatchObject({ kind: 'map', typeName: 'Dict', size: 1, entries: [{ key: { kind: 'string', value: 'a' }, value: { kind: 'number', value: '1' } }] });
    expect(byLine.get(14)).toMatchObject({ kind: 'set', typeName: 'Set', size: 1, items: [{ kind: 'number', value: '1' }] });
    expect(byLine.get(15)).toMatchObject({ kind: 'bytes', byteLength: 2, items: [{ kind: 'number', value: '1' }, { kind: 'number', value: '2' }] });
    expect(byLine.get(16)).toMatchObject({ kind: 'object', repr: '<<1:size(3)>>' });
    expect(byLine.get(17)).toEqual({ kind: 'boolean', value: true });
    expect(byLine.get(18)).toMatchObject({ kind: 'object', repr: '//fn(a, b) { ... }' });
    expect(byLine.get(19)).toMatchObject({ kind: 'array', length: 150 });
  });

  it('should open the rest of a long list by its handle', async () => {
    const execution = executor.start({ workingDirectory: os.tmpdir(), packageStoreDirectory: os.tmpdir(), source: 'import gleam/list\nlist.repeat(7, 150)' });
    const messages: WorkerMessage[] = [];
    execution.onMessage((message) => messages.push(message));
    await expect.poll(() => messages.some((message) => message.type === 'idle'), { timeout: 10_000 }).toBe(true);
    const preview = messages.flatMap((message) => (message.type === 'records' ? message.records : [])).at(0)?.value;
    expect(preview).toMatchObject({ kind: 'array', length: 150 });
    const handle = preview && 'handle' in preview ? preview.handle : undefined;
    expect(handle).toBeTypeOf('number');
    execution.expand({ type: 'expand', id: 1, handle: handle ?? 0, offset: 100, limit: 3 });
    await expect.poll(() => messages.find((message) => message.type === 'expanded'), { timeout: 10_000 }).toMatchObject({
      expansion: { kind: 'children', total: 150, children: [{ name: '100', value: { kind: 'number', value: '7' } }, { name: '101' }, { name: '102' }] },
    });
    execution.terminate();
  });
});

describe('Gleam run errors', () => {
  it("should show what a failed let assert had, in Gleam's notation", async () => {
    const outcome = await run('let assert [first] = [1, 2] as "one item"\nfirst').outcome;
    expect(outcome.error).toMatchObject({ kind: 'runtime', name: 'let assert', line: 1 });
    expect(outcome.error?.message).toBe('one item\nValue: [1, 2]');
  });

  it('should show both sides of a failed assert', async () => {
    const outcome = await run('let x = 2\nassert x + 1 == 4').outcome;
    expect(outcome.error).toMatchObject({ name: 'assert', line: 2 });
    expect(outcome.error?.message).toContain('Left: 3\nRight: 4');
  });
});

describe('a Gleam tab with its own main', () => {
  it('should run it as the module it is, showing what //? and logpoints point at', async () => {
    const outcome = await run('import gleam/int\npub fn main() {\n  let x = int.add(20, 22) //?\n  x * 10\n}', [4]).outcome;
    expect(outcome.error).toBeUndefined();
    expect(entries(outcome)).toEqual([
      [3, 'number: 42'],
      [4, 'number: 420'],
    ]);
  });
});
