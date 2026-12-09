import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { beamRun } from '../src/beam-run.ts';
import { loadGleamCompiler } from '../src/compiler.ts';
import type { GleamCompiler } from '../src/compiler.ts';
import { prepareRun } from '../src/prepare.ts';
import type { PreparedRun } from '../src/prepare.ts';
import { readVendorLabels, snakeCase } from '../src/record-labels.ts';
import { loadScriptParser } from '../src/script-parser.ts';
import type { ScriptParser } from '../src/script-parser.ts';
import { vendorPaths } from '../src/vendor.ts';

// Gleam on the BEAM: the tab wrapped and compiled for Erlang, as
// the runner's `gleam/run` takes it. That the runner runs it is the desktop
// test's (gleam-beam-bridge.test.ts) and the runner's own (gleam_contract_test.exs).

let parser: ScriptParser;
let compiler: GleamCompiler;

beforeAll(async () => {
  parser = await loadScriptParser();
  compiler = await loadGleamCompiler(vendorPaths);
});

afterAll(() => compiler.dispose());

const prepare = (source: string, logpoints?: number[]): Promise<PreparedRun | null> =>
  prepareRun(source, { parser, compile: async (module, target) => compiler.compile(module, target), target: 'erlang', ...(logpoints ? { logpoints } : {}) });

async function compiled(source: string, logpoints?: number[]) {
  const prepared = await prepare(source, logpoints);
  if (!prepared?.ok) throw new Error(`did not compile: ${JSON.stringify(prepared)}`);
  return { prepared, ...beamRun(prepared, readVendorLabels(vendorPaths)) };
}

describe('a Gleam tab on the BEAM', () => {
  it("should call the runner's probe module and plan the probes on the tab's lines", async () => {
    const { prepared, module, plan } = await compiled('import gleam/io\nimport gleam/list\nio.println("hi")\nlet xs = list.map([1, 2], fn(x) { x * 2 }) //?\nlist.length(xs)');
    expect(prepared.wrapped.module).toContain('@external(erlang, "iskorka_probe", "at")');
    expect(module).toContain('(iskorka_probe:at(1))(gleam_stdlib:println(~"hi"))');
    expect(plan.statements).toEqual([
      { probeId: 1, line: 3 },
      { probeId: 2, line: 4 },
      { probeId: 3, line: 5 },
    ]);
    expect(plan.shown).toEqual([
      { probeId: 2, line: 4, source: 'magic-comment' },
      { probeId: 3, line: 5, source: 'auto-log' },
    ]);
    expect(plan.echoes).toEqual([]);
    // The wrapper's own lines (`pub fn main() {`, the probe's declaration) map to no tab line.
    expect(plan.sourceLines).toContain(null);
    expect([...new Set(plan.sourceLines.filter((line) => line !== null))]).toEqual([1, 2, 3, 4, 5]);
  });

  it("should route echo to the runner's probe and keep the compiler's own under another name", async () => {
    const { module, plan } = await compiled('let x = 2\necho x as "the x"\necho x + 1');
    expect(module).toMatch(/^echo@gleam\(Value, Message, Filepath, Line\) ->$/m);
    expect(module).toMatch(/\necho\(Value, Message, _Filepath, Line\) ->\n {4}iskorka_probe:echo\(Value, Message, Line\)\.\n$/);
    expect(plan.echoes.map(({ line }) => line)).toEqual([2, 3]);
    // Each module line of an echo is where the compiler says it is.
    for (const { moduleLine } of plan.echoes) expect(module).toContain(`~"src/main.gleam", ${moduleLine})`);
  });

  it('should leave a module without echo as the compiler wrote it', async () => {
    const { prepared, module } = await compiled('1 + 2');
    expect(module).toBe(prepared.code);
  });

  it('should take a logpoint like the JS target does', async () => {
    const { plan } = await compiled('let a = 1\nlet b = a + 1\nb', [2]);
    expect(plan.shown).toEqual([
      { probeId: 2, line: 2, source: 'logpoint' },
      { probeId: 3, line: 3, source: 'auto-log' },
    ]);
  });

  it("should give the runner the labels of the tab's records beside the packages'", async () => {
    const { plan } = await compiled('pub type Shape {\n  Circle(radius: Float)\n  Rect(Float, height: Float)\n  HTTPError\n}\nCircle(1.0)');
    expect(plan.labels['circle/2']).toEqual([{ module: 'main', variant: 'Circle', labels: ['radius'] }]);
    expect(plan.labels['rect/3']).toEqual([{ module: 'main', variant: 'Rect', labels: [null, 'height'] }]);
    expect(plan.labels['h_t_t_p_error/1']).toEqual([{ module: 'main', variant: 'HTTPError', labels: [] }]);
    // The packages' are there too; a tab's Some(x) would join gleam/option's.
    expect(plan.labels['some/2']).toEqual([{ module: 'gleam/option', variant: 'Some', labels: [null] }]);
  });

  it("should tag a variant as the compiler does, the same as the vendored table's keys", () => {
    expect(snakeCase('HTTPError')).toBe('h_t_t_p_error');
    expect(snakeCase('Version2Beta')).toBe('version2_beta');
    for (const [key, candidates] of Object.entries(readVendorLabels(vendorPaths))) {
      for (const { variant, labels } of candidates) expect(`${snakeCase(variant)}/${labels.length + 1}`).toBe(key);
    }
  });

  it('should compile gleam_erlang and fail what the JS target only has, with its hint', async () => {
    expect((await prepare('import gleam/erlang/process\nprocess.self()'))?.ok).toBe(true);
    const failed = await prepare('@external(javascript, "./x.mjs", "f")\nfn f() -> Int\nf()');
    expect(failed).toMatchObject({ ok: false, error: { kind: 'syntax', line: 3 } });
  });
});
