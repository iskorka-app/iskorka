import { useEffect, useState } from 'react';

/**
 * How long a run goes, or the code does not parse, before the output says so
 * beyond its marks: a run that ends at once (most runs while typing) would
 * only flash the pill and the error's underline.
 */
export const NOTICE_AFTER_MS = 500;

/** Whether `condition` has been true for `ms` without a break. */
export function useHeld(condition: boolean, ms: number = NOTICE_AFTER_MS): boolean {
  const [held, setHeld] = useState(false);
  useEffect(() => {
    if (!condition) {
      setHeld(false);
      return undefined;
    }
    const timer = setTimeout(() => setHeld(true), ms);
    return () => clearTimeout(timer);
  }, [condition, ms]);
  return condition && held;
}
