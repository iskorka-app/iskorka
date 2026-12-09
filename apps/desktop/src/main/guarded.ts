// A callback main hands to Electron or Node (an IPC listener, an event, a
// timer) must not let an error escape: one that does is an uncaught
// exception of the whole process. Here it is reported instead, with where it
// came from; the callback itself is kept free of Electron for tests.

/** Wraps `listener` so that what it throws, or the promise it returns rejects with, goes to `report`. */
export function guarded<Args extends unknown[]>(source: string, listener: (...args: Args) => unknown, report: (error: unknown, source: string) => void): (...args: Args) => void {
  return (...args) => {
    try {
      const result = listener(...args);
      if (result instanceof Promise) result.catch((error: unknown) => report(error, source));
    } catch (error) {
      report(error, source);
    }
  };
}
