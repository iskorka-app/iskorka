import { describe, expect, it } from 'vitest';

import type { Entry, RunErrorInfo } from '@iskorka/engine-protocol';

import { composeOutput } from '../src/renderer/src/output/stale-output.ts';
import type { RunOutput, ShownOutput } from '../src/renderer/src/output/stale-output.ts';

const value = (line: number | null, text: string): Entry => ({ line, source: 'auto-log', value: { kind: 'string', value: text } });
const runtimeError = (line: number, message: string): RunErrorInfo => ({ kind: 'runtime', name: 'TypeError', message, line });
const syntaxError = (line: number): RunErrorInfo => ({ kind: 'syntax', name: 'SyntaxError', message: 'Unexpected token', line });

const nothing: ShownOutput = { entries: [], error: null, dropped: [] };
const running = (output: Partial<RunOutput> = {}): RunOutput => ({ entries: [], error: null, dropped: [], status: 'running', ...output });

// Lines 1, 2 and 4 of the previous run, and a library's own output.
const previous: ShownOutput = {
  entries: [value(1, 'one'), value(2, 'two'), value(null, 'warning'), value(4, 'four')],
  error: null,
  dropped: [],
};

describe('composeOutput', () => {
  it('should keep the whole previous output, stale, while the new run has produced nothing', () => {
    const shown = composeOutput(previous, running());
    expect(shown.entries).toEqual(previous.entries);
    expect([...shown.stale.lines].sort()).toEqual([1, 2, 4]);
    expect(shown.stale.unattributed).toBe(true);
    expect(shown.stale.reason).toBe('running');
  });

  it('should show the new entries of the lines the run reached, and keep the lines below stale', () => {
    const shown = composeOutput(previous, running({ entries: [value(1, 'ONE')] }));
    expect(shown.entries).toEqual([value(1, 'ONE'), value(2, 'two'), value(null, 'warning'), value(4, 'four')]);
    expect([...shown.stale.lines].sort()).toEqual([2, 4]);
  });

  it('should replace all the previous entries of a line once the run produced one for it', () => {
    const loop: ShownOutput = { entries: [value(3, 'a'), value(3, 'b'), value(3, 'c')], error: null, dropped: [] };
    const shown = composeOutput(loop, running({ entries: [value(3, 'x')] }));
    expect(shown.entries).toEqual([value(3, 'x')]);
    expect(shown.stale.lines.size).toBe(0);
  });

  it('should keep the previous unattributed output stale until the run prints its own', () => {
    const before = composeOutput(previous, running({ entries: [value(1, 'ONE')] }));
    expect(before.stale.unattributed).toBe(true);
    const after = composeOutput(previous, running({ entries: [value(1, 'ONE'), value(null, 'new warning')] }));
    expect(after.entries.filter((entry) => entry.line === null)).toEqual([value(null, 'new warning')]);
    expect(after.stale.unattributed).toBe(false);
  });

  it("should keep the previous run's error stale until the run ends", () => {
    const failed: ShownOutput = { entries: [value(1, 'one')], error: runtimeError(3, 'boom'), dropped: [] };
    const shown = composeOutput(failed, running({ entries: [value(1, 'ONE')] }));
    expect(shown.error).toEqual(runtimeError(3, 'boom'));
    expect(shown.stale.error).toBe(true);
  });

  it("should show the run's own error as current", () => {
    const failed: ShownOutput = { entries: [], error: runtimeError(3, 'boom'), dropped: [] };
    const shown = composeOutput(failed, running({ error: runtimeError(5, 'new') }));
    expect(shown.error).toEqual(runtimeError(5, 'new'));
    expect(shown.stale.error).toBe(false);
  });

  it('should drop the lines the run did not reach once it ends', () => {
    const shown = composeOutput(previous, { ...running({ entries: [value(1, 'ONE')] }), status: 'completed' });
    expect(shown.entries).toEqual([value(1, 'ONE')]);
    expect(shown.stale).toEqual({ lines: new Set(), unattributed: false, error: false, reason: null });
  });

  it('should show only what a stopped run produced', () => {
    const failed: ShownOutput = { ...previous, error: runtimeError(4, 'boom') };
    const shown = composeOutput(failed, { ...running(), status: 'stopped' });
    expect(shown.entries).toEqual([]);
    expect(shown.error).toBeNull();
    expect(shown.stale.reason).toBeNull();
  });

  it('should keep everything on screen stale, and the syntax error current, when the code does not parse', () => {
    const halfway = composeOutput(previous, running({ entries: [value(1, 'ONE')] }));
    const shown = composeOutput(halfway, { ...running({ error: syntaxError(2) }), status: 'failed' });
    expect(shown.entries).toEqual(halfway.entries);
    expect([...shown.stale.lines].sort()).toEqual([1, 2, 4]);
    expect(shown.stale.unattributed).toBe(true);
    expect(shown.error).toEqual(syntaxError(2));
    expect(shown.stale.error).toBe(false);
    expect(shown.stale.reason).toBe('syntax');
  });

  it('should not keep a syntax error as the previous error of the next run', () => {
    const broken = composeOutput(previous, { ...running({ error: syntaxError(2) }), status: 'failed' });
    const shown = composeOutput(broken, running());
    expect(shown.error).toBeNull();
    expect(shown.stale.error).toBe(false);
    expect([...shown.stale.lines].sort()).toEqual([1, 2, 4]);
  });

  it('should mark nothing when there was nothing before and the run is silent', () => {
    const shown = composeOutput(nothing, running());
    expect(shown.entries).toEqual([]);
    expect(shown.stale.reason).toBeNull();
  });

  it('should keep the dropped counts of the lines the run has not reached', () => {
    const flooded: ShownOutput = { entries: [value(1, 'one'), value(4, 'four')], error: null, dropped: [{ line: 4, count: 7 }, { line: 1, count: 2 }] };
    const shown = composeOutput(flooded, running({ entries: [value(1, 'ONE')], dropped: [{ line: 1, count: 3 }] }));
    expect(shown.dropped).toEqual([{ line: 1, count: 3 }, { line: 4, count: 7 }]);
  });

  it('should compose the same way over a screen that is already half new (typing reruns the code)', () => {
    const halfway = composeOutput(previous, running({ entries: [value(1, 'ONE')] }));
    const shown = composeOutput(halfway, running({ entries: [value(2, 'TWO')] }));
    expect(shown.entries).toEqual([value(2, 'TWO'), value(1, 'ONE'), value(null, 'warning'), value(4, 'four')]);
    expect([...shown.stale.lines].sort()).toEqual([1, 4]);
  });
});
