import { describe, expect, it } from 'vitest';

import type { ProbeSite } from '../src/instrument/instrument.ts';
import { restoreTabText } from '../src/runtime/tab-text.ts';

function probe(id: number, line: number, standsFor?: ProbeSite['standsFor']): ProbeSite {
  return { id, kind: 'magic-comment', line, start: { line, column: 0 }, end: { line, column: 10 }, ...(standsFor ? { standsFor } : {}) };
}

describe('restoreTabText', () => {
  it('should put back the code a probe on the error line stands for', () => {
    const probes = [probe(1, 2, { helper: 'probe', text: 'first' }), probe(2, 5, { helper: 'probe', text: 'second' })];
    expect(restoreTabText('__crab12cd_probe(...) is not a function', 5, probes)).toBe('second is not a function');
  });

  it('should keep the call marks of a console call', () => {
    const probes = [probe(1, 3, { helper: 'console', text: 'console.warn' })];
    expect(restoreTabText('__crab12cd_console(...) is not a function', 3, probes)).toBe('console.warn(...) is not a function');
  });

  it('should print what V8 prints for an unnamed expression when two probes could be meant', () => {
    const probes = [probe(1, 4, { helper: 'probe', text: 'a' }), probe(2, 4, { helper: 'probe', text: 'b' })];
    expect(restoreTabText('__crab12cd_probe(...) is not a constructor', 4, probes)).toBe('(intermediate value) is not a constructor');
  });

  it('should use the only stand-in of a helper when the error has no line', () => {
    const probes = [probe(1, 7, { helper: 'member', text: 'obj.m' })];
    expect(restoreTabText('__crab12cd_member(...) is not a function', undefined, probes)).toBe('obj.m is not a function');
  });

  it('should leave a message that names no probe of this run as it is', () => {
    const probes = [probe(1, 1)];
    expect(restoreTabText('__crab12cd_probe(...) is not a function', 1, probes)).toBe('__crab12cd_probe(...) is not a function');
    expect(restoreTabText('x is not a function', 1, probes)).toBe('x is not a function');
  });
});
