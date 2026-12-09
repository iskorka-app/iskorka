import type { RunError } from '../engine/use-runner.ts';

/** An error as one line of output: `TypeError: x is not a function`. */
export function errorText(error: RunError): string {
  return `${error.name}: ${error.message}`;
}

/** The frames of an error's stack. A V8 stack starts with the name and message, shown above the frames already. */
export function errorStackFrames(error: RunError): string {
  const stack = error.stack ?? '';
  const header = errorText(error);
  const frames = stack.startsWith(header) ? stack.slice(header.length) : stack;
  return frames.replace(/^\n+/, '').trimEnd();
}
