import type { ConsoleLevel, ValueNode } from '@iskorka/engine-protocol';

import { serializeValue } from './serialize.ts';
import type { ValueRegistry } from './serialize.ts';

export interface ProbeRecord {
  /** Null for console output a library printed on its own. */
  probeId: number | null;
  /** Probed value (probes other than console). */
  value?: ValueNode;
  /** Console call arguments. */
  args?: ValueNode[];
  level?: ConsoleLevel;
}

/** A property key, or a reader for a member that is not reachable by key (`#private`, `super.m`). */
export type MemberKey = PropertyKey | ((object: unknown) => unknown);

export interface ProbeRuntime {
  /** Records a value (or `transform(value)` for `//? $…`) and returns the value unchanged. */
  probe: <T>(probeId: number, value: T, transform?: (value: T) => unknown) => T;
  /** Records `object[key]` for a probed callee and keeps `this` bound for the call. */
  probeMember: (probeId: number, object: unknown, key: MemberKey) => unknown;
  /**
   * Records a member link probed inside an optional chain the instrument has
   * split. Returns undefined to carry the chain's short circuit on (the next
   * link is made optional), a bound function for a call, or a stand-in that
   * throws where the original chain would have thrown on a nullish value.
   */
  probeChainLink: (probeId: number, object: unknown, key: MemberKey, label: string, nextOptional: boolean, nextIsCall: boolean) => unknown;
  /** An unprobed member link of the same split chain, between its first `?.` and the probe. */
  chainStep: (object: unknown, key: MemberKey, label: string, nextOptional: boolean) => unknown;
  /** A console call written in the tab code; records its arguments. */
  probeConsole: (probeId: number, level: ConsoleLevel, ...args: unknown[]) => void;
  /** Output that shows a value after an optional printed label, as Gleam's `echo` (and Elixir's IO.inspect) do. */
  probeInspect: (probeId: number, label: string | undefined, value: unknown) => void;
  /** Routes the global console (used by libraries) into unattributed records. */
  captureLibraryConsole: () => void;
  /** Routes process.stdout/stderr writes into unattributed records (stderr as errors). */
  captureProcessOutput: () => void;
  /** Sends buffered records now instead of at the next batch tick. */
  flush: () => void;
}

const CONSOLE_LEVELS: readonly ConsoleLevel[] = ['log', 'info', 'warn', 'error', 'debug'];

function readMember(object: unknown, key: MemberKey): unknown {
  return typeof key === 'function' ? key(object) : (object as Record<PropertyKey, unknown>)[key];
}

// Stands in for a nullish value in the middle of a split optional chain. The
// chain goes on with `?.`, which would skip a real nullish value, so this one
// throws the TypeError the original chain throws when it reads or calls it.
function tripwire(value: null | undefined, label: string): unknown {
  return new Proxy(function tripwireTarget() {}, {
    get: (_target, key) => {
      throw new TypeError(`Cannot read properties of ${String(value)} (reading '${String(key)}')`);
    },
    apply: () => {
      throw new TypeError(`${label} is not a function`);
    },
  });
}

/** What a member link of a split optional chain hands to the next link. */
function chainValue(object: unknown, value: unknown, label: string, nextOptional: boolean, nextIsCall: boolean): unknown {
  if (value === null || value === undefined) return nextOptional ? value : tripwire(value, label);
  return nextIsCall && typeof value === 'function' ? value.bind(object) : value;
}

type WriteCallback = (error?: Error | null) => void;

declare global {
  // Read by the instrumented tab code through its prelude.
  var __iskorkaProbes: ProbeRuntime | undefined;
}

/** Records are sent in batches about once per frame. */
export const RECORD_BATCH_INTERVAL_MS = 16;
/** A line inside a hot loop keeps its first entries; the rest are only counted. */
export const MAX_RECORDS_PER_PROBE = 1000;
/** Caps the memory and traffic of one run whatever its shape. */
export const MAX_RECORDS_PER_RUN = 10_000;

/** Dropped records per probe id; unattributed console output uses the key `null`. */
export type DroppedRecords = Map<number | null, number>;

// Records over a limit are counted but never previewed, so a loop that logs a
// million times costs a counter increment per iteration, not a serialization.
/** How a run's values become previews: JS's by default, Gleam's in a Gleam run. */
export type ValueSerializer = (value: unknown) => ValueNode;

export function createProbeRuntime(
  sendRecords: (records: ProbeRecord[], dropped: DroppedRecords | undefined) => void,
  registry: ValueRegistry,
  serialize: ValueSerializer = (value) => serializeValue(value, registry),
): ProbeRuntime {
  let buffer: ProbeRecord[] = [];
  let batchTimer: ReturnType<typeof setTimeout> | undefined;
  let recordedInRun = 0;
  const recordedPerProbe = new Map<number | null, number>();
  const dropped: DroppedRecords = new Map();
  let droppedChanged = false;

  const flush = (): void => {
    if (batchTimer !== undefined) clearTimeout(batchTimer);
    batchTimer = undefined;
    if (buffer.length === 0 && !droppedChanged) return;
    const batch = buffer;
    buffer = [];
    sendRecords(batch, droppedChanged ? new Map(dropped) : undefined);
    droppedChanged = false;
  };

  const scheduleFlush = (): void => {
    batchTimer ??= setTimeout(flush, RECORD_BATCH_INTERVAL_MS);
  };

  /** Whether a probe may record one more value; counts it as dropped otherwise. */
  const admit = (probeId: number | null): boolean => {
    const recorded = recordedPerProbe.get(probeId) ?? 0;
    if (recorded >= MAX_RECORDS_PER_PROBE || recordedInRun >= MAX_RECORDS_PER_RUN) {
      dropped.set(probeId, (dropped.get(probeId) ?? 0) + 1);
      droppedChanged = true;
      scheduleFlush();
      return false;
    }
    recordedPerProbe.set(probeId, recorded + 1);
    recordedInRun += 1;
    return true;
  };

  const push = (probeRecord: ProbeRecord): void => {
    buffer.push(probeRecord);
    scheduleFlush();
  };
  const record = (probeId: number, value: unknown): void => {
    if (admit(probeId)) push({ probeId, value: serialize(value) });
  };
  const recordConsole = (probeId: number | null, level: ConsoleLevel, args: unknown[]): void => {
    if (admit(probeId)) push({ probeId, level, args: args.map(serialize) });
  };

  return {
    probe(probeId, value, transform) {
      if (!transform) {
        record(probeId, value);
        return value;
      }
      try {
        if (admit(probeId)) push({ probeId, value: serialize(transform(value)) });
      } catch (error) {
        // A failing `$` expression shows its error in place of the value; the run goes on.
        push({ probeId, value: serialize(error) });
      }
      return value;
    },
    probeMember(probeId, object, key) {
      const value = readMember(object, key);
      record(probeId, value);
      return typeof value === 'function' ? value.bind(object) : value;
    },
    // A nullish object here can only mean the chain has short-circuited: a
    // real nullish value before a non-optional link arrives as a tripwire.
    probeChainLink(probeId, object, key, label, nextOptional, nextIsCall) {
      if (object === null || object === undefined) {
        record(probeId, undefined);
        return undefined;
      }
      const value = readMember(object, key);
      record(probeId, value);
      return chainValue(object, value, label, nextOptional, nextIsCall);
    },
    chainStep(object, key, label, nextOptional) {
      if (object === null || object === undefined) return undefined;
      return chainValue(object, readMember(object, key), label, nextOptional, false);
    },
    probeConsole(probeId, level, ...args) {
      recordConsole(probeId, level, args);
    },
    probeInspect(probeId, label, value) {
      if (admit(probeId)) push({ probeId, level: 'log', args: label === undefined ? [] : [serialize(label)], value: serialize(value) });
    },
    captureLibraryConsole() {
      for (const level of CONSOLE_LEVELS) {
        console[level] = (...args: unknown[]) => recordConsole(null, level, args);
      }
    },
    captureProcessOutput() {
      const capture = (level: ConsoleLevel): typeof process.stdout.write =>
        ((chunk: string | Uint8Array, encodingOrCallback?: BufferEncoding | WriteCallback, callback?: WriteCallback): boolean => {
          const encoding = typeof encodingOrCallback === 'string' ? encodingOrCallback : 'utf8';
          const text = typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString(encoding);
          // A write usually ends with the newline a terminal needs; the entry is the text itself.
          recordConsole(null, level, [text.endsWith('\n') ? text.slice(0, -1) : text]);
          (typeof encodingOrCallback === 'function' ? encodingOrCallback : callback)?.();
          return true;
        }) as typeof process.stdout.write;
      process.stdout.write = capture('log');
      process.stderr.write = capture('error');
    },
    flush,
  };
}
