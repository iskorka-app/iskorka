import { describe, expect, it } from 'vitest';

import type { RunErrorInfo } from '@iskorka/engine-protocol';

import { errorStackFrames, errorText } from '../src/renderer/src/output/run-error.ts';

const runtime = (fields: Partial<RunErrorInfo>): RunErrorInfo => ({ kind: 'runtime', name: 'Error', message: 'boom', ...fields });

describe('run error', () => {
  it('should write an error as its name and message', () => {
    expect(errorText(runtime({ name: 'TypeError', message: 'x is not a function' }))).toBe('TypeError: x is not a function');
  });

  it('should leave out the name and message a V8 stack starts with', () => {
    const error = runtime({ stack: 'Error: boom\n    at fail (tab.js:1:28)\n    at tab.js:2:1' });
    expect(errorStackFrames(error)).toBe('    at fail (tab.js:1:28)\n    at tab.js:2:1');
  });

  it('should leave out a message of several lines at the start of the stack', () => {
    const error = runtime({ message: 'first\nsecond', stack: 'Error: first\nsecond\n    at tab.js:1:7' });
    expect(errorStackFrames(error)).toBe('    at tab.js:1:7');
  });

  it('should keep a stack of frames only, as the BEAM sends it', () => {
    const error = runtime({ name: 'ArithmeticError', message: 'bad argument in arithmetic expression', stack: '    tab.exs:2: Boom.go/1\n' });
    expect(errorStackFrames(error)).toBe('    tab.exs:2: Boom.go/1');
  });

  it('should have no frames without a stack or with a header only', () => {
    expect(errorStackFrames(runtime({}))).toBe('');
    expect(errorStackFrames(runtime({ stack: 'Error: boom' }))).toBe('');
  });
});
