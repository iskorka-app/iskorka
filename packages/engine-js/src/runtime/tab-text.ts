import type { ProbeSite } from '../instrument/instrument.ts';

// V8 names what it could not call, construct or iterate by printing that
// expression. When a probe wraps the expression, V8 prints the probe helper
// instead: `__crx1y2z3_console(...) is not a function`. The instrumentation
// marks such probes with the code they stand for (ProbeSite.standsFor), and
// this puts that code back, so the message reads as Node's would.
//
// Only errors the app shows are fixed: uncaught ones and error values in the
// output. `error.message` read by the tab code itself keeps the helper name;
// that would take a different shape of instrumentation, not a rewrite.

const HELPER = '__cr[0-9a-z]{1,6}_(probe|member|chainLink|console)';
const NOT_ITERABLE = new RegExp(`${HELPER} is not a function or its return value is not (async )?iterable`, 'g');
const CALLED = new RegExp(`${HELPER}\\(\\.\\.\\.\\)`, 'g');
/** What V8 itself prints for an expression it cannot name. */
const UNNAMED = '(intermediate value)';

type Helper = NonNullable<ProbeSite['standsFor']>['helper'];

/**
 * The code a helper stands for at the error's line. Undefined when no probe
 * stands in that way (the message only looks like a probe's), null when more
 * than one could be meant.
 */
function standInText(helper: Helper, line: number | undefined, probes: readonly ProbeSite[]): string | null | undefined {
  const all = probes.filter((probe) => probe.standsFor?.helper === helper);
  if (all.length === 0) return undefined;
  const onLine = line === undefined ? [] : all.filter((probe) => probe.start.line <= line && line <= probe.end.line);
  const texts = new Set((onLine.length > 0 ? onLine : all).map((probe) => probe.standsFor?.text));
  const [text] = texts;
  return texts.size === 1 && text !== undefined ? text : null;
}

export function restoreTabText(message: string, line: number | undefined, probes: readonly ProbeSite[]): string {
  if (!message.includes('__cr')) return message;
  return message
    .replace(NOT_ITERABLE, (match, helper: Helper, async: string | undefined) => {
      const text = standInText(helper, line, probes);
      if (text === undefined) return match;
      const iterable = `${async ?? ''}iterable`;
      // A console call stands for its callee, which V8 names the same way.
      if (helper === 'console') return `${text ?? UNNAMED} is not a function or its return value is not ${iterable}`;
      return `${text ?? UNNAMED} is not ${iterable}`;
    })
    .replace(CALLED, (match, helper: Helper) => {
      const text = standInText(helper, line, probes);
      if (text === undefined) return match;
      if (text === null) return UNNAMED;
      return helper === 'console' ? `${text}(...)` : text;
    });
}
