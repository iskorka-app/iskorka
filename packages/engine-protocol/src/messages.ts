// Engine protocol (v0.1 frozen 2026-11-23, now 0.4): docs/protocol/engine-protocol-v0.1.md
// describes it and lists how it differs from the Elixir/Gleam draft. Any change
// to message shapes is a new protocol version.

export const PROTOCOL_VERSION = '0.4';

export const Methods = {
  initialize: 'initialize',
  run: 'run',
  cancelRequest: '$/cancelRequest',
  runEntries: 'run/entries',
  runDiagnostics: 'run/diagnostics',
  runError: 'run/error',
  valueExpand: 'value/expand',
} as const;

export interface InitializeParams {
  protocolVersion: string;
}

export interface EngineCapabilities {
  languages: string[];
  environments: string[];
  /**
   * The comments that show a value: `line` ends a line (`//?`, `#?`),
   * `inline` sits inside an expression (`/*?*\/`). Absent: none (optional
   * since 0.4, as each form is; Elixir has only the line form).
   */
  magicComments?: { line?: string; inline?: string };
  logpoints: boolean;
  /** The engine honours `loopGuard` in `run` (protocol 0.2). */
  loopGuard: boolean;
  /** Values carry handles that `value/expand` opens further (protocol 0.2). */
  lazyValues: boolean;
  /** How a run is cancelled: the engine discards the run's whole execution context. Absent: no Stop (optional since 0.4). */
  cancel?: 'terminate';
}

export interface InitializeResult {
  protocolVersion: string;
  engine: { id: string; version: string };
  capabilities: EngineCapabilities;
}

/**
 * Stops a loop that runs too long without yielding to the event loop, with an
 * error on the loop's line. Either limit or both; absent means no guard (Stop only).
 */
export interface LoopGuard {
  timeMs?: number;
  iterations?: number;
}

export interface RunParams {
  runId: string;
  code: string;
  /** 1-based lines with a logpoint. */
  logpoints?: number[];
  loopGuard?: LoopGuard;
}

/**
 * completed — the code finished on its own (no timers or sockets left);
 * failed — it stopped on an uncaught error; stopped — cancelled by the user;
 * superseded — replaced by the next run of the same tab.
 */
export type RunStatus = 'completed' | 'failed' | 'stopped' | 'superseded';

/** Response to `run`, sent when the run ends. */
export interface RunResult {
  status: RunStatus;
  durationMs: number;
}

export type EntrySource = 'auto-log' | 'magic-comment' | 'logpoint' | 'console';

export type ConsoleLevel = 'log' | 'info' | 'warn' | 'error' | 'debug';

/**
 * A value as the engine saw it at the moment of the entry: a preview tree a
 * few levels deep. Containers past the preview depth come without children;
 * collections and strings say their full size when they are cut short.
 * `handle` (protocol 0.2) is set on a container the preview cut and on a
 * getter: `value/expand` opens it while the run's values are kept.
 */
export type ValueNode =
  | { kind: 'undefined' }
  | { kind: 'null' }
  | { kind: 'boolean'; value: boolean }
  /** As text, so -0, NaN and Infinity survive. */
  | { kind: 'number'; value: string }
  | { kind: 'bigint'; value: string }
  /**
   * `length` (UTF-16 units) is present only when `value` was cut short.
   * An engine that cannot count characters cheaply gives `byteLength` (UTF-8)
   * instead (0.4: BEAM strings over 1 MiB).
   */
  | { kind: 'string'; value: string; length?: number; byteLength?: number }
  | { kind: 'symbol'; description: string }
  | { kind: 'function'; name: string; isClass?: boolean; isAsync?: boolean; isGenerator?: boolean }
  /** `iso` is null for an invalid date. */
  | { kind: 'date'; iso: string | null }
  | { kind: 'regexp'; source: string; flags: string }
  | { kind: 'error'; name: string; message: string; stack?: string; cause?: ValueNode }
  | { kind: 'promise' }
  /** `hint` (0.4) tells a BEAM list of character codes or of `{atom, value}` pairs from other lists. */
  | { kind: 'array'; typeName?: string; length: number; items?: ValueNode[]; handle?: number; hint?: 'charlist' | 'keyword' }
  | { kind: 'set'; typeName?: string; size: number; items?: ValueNode[]; handle?: number }
  | { kind: 'map'; typeName?: string; size: number; entries?: Array<{ key: ValueNode; value: ValueNode }>; handle?: number }
  /**
   * `typeName` is the class name (a struct's module on the BEAM); absent for
   * a plain object. `repr` (0.4) is the engine's own text for the value, such
   * as `1..3` or `~D[2026-11-24]`: the client shows it instead of the fields.
   */
  | { kind: 'object'; typeName?: string; size: number; properties?: Array<{ key: string; value: ValueNode }>; handle?: number; repr?: string }
  /** An accessor property; it is not called while taking the preview, only by `value/expand`. */
  | { kind: 'getter'; handle?: number }
  /** A reference back to an object that contains it. */
  | { kind: 'circular'; typeName?: string }
  /** Something shown only by its type (Proxy, WeakMap, ArrayBuffer, …). */
  | { kind: 'opaque'; typeName: string }
  /**
   * A DOM node (protocol 0.3, environments with a page). `nodeType` is the DOM's
   * (1 element, 3 text, 8 comment, 9 document, 10 doctype, 11 fragment);
   * `name` an element's local name, a doctype's name, otherwise `#text`,
   * `#comment`, `#document`, `#document-fragment`. `text` is a text or
   * comment node's data, or an element's only short text child. `childCount`
   * leaves out whitespace-only text; `value/expand` pages through the children.
   */
  | {
      kind: 'node';
      nodeType: number;
      name: string;
      attributes?: Array<{ name: string; value: string }>;
      text?: string;
      childCount: number;
      handle?: number;
    }
  // BEAM values (0.4). An atom as Elixir writes it (`:ok`, `String`);
  // `nil`, `true` and `false` come as `null` and `boolean`.
  | { kind: 'atom'; text: string }
  | { kind: 'tuple'; size: number; items?: ValueNode[]; handle?: number }
  /** A binary that is not UTF-8 text: its bytes as numbers. (A bitstring that is not whole bytes stays `opaque`.) */
  | { kind: 'bytes'; byteLength: number; items?: ValueNode[]; handle?: number }
  /** A process, reference or port, as Elixir prints it (`#PID<0.1.0>`). */
  | { kind: 'ref'; typeName: 'PID' | 'Reference' | 'Port'; text: string };

export type ValueKind = ValueNode['kind'];

export interface Entry {
  /**
   * 1-based line of the tab code the entry belongs to; null for an
   * unattributed entry (output a library produced on its own).
   */
  line: number | null;
  source: EntrySource;
  /** Set for console entries. */
  level?: ConsoleLevel;
  /**
   * The probed value. On a console entry (0.4), the term the code asked to
   * show (Elixir's `IO.inspect`, `dbg`), written as a value after the
   * printed `args`, so a string keeps its quotes.
   */
  value?: ValueNode;
  /** Console call arguments, or with a `value` the text printed before it (a label, `dbg`'s code). */
  args?: ValueNode[];
}

export interface ValueExpandParams {
  runId: string;
  handle: number;
  /** First child to return; children are numbered in preview order. */
  offset?: number;
  /** At most this many children (default 100, at most 1000). */
  limit?: number;
}

/** A child of an expanded container: `name` for object keys and array indexes, `key` for map keys, neither for set items. */
export interface ValueChild {
  name?: string;
  key?: ValueNode;
  value: ValueNode;
}

/**
 * Result of `value/expand`: a page of a container's children, or what a
 * getter returned (`threw` when it threw; `value` is then the error).
 * An unknown or expired handle answers with error code `valueExpired`.
 */
export type ValueExpansion =
  | { kind: 'children'; total: number; children: ValueChild[] }
  | { kind: 'value'; value: ValueNode; threw?: boolean };

/** Entries the engine did not send because a line or the run hit its limit. */
export interface DroppedCount {
  line: number | null;
  count: number;
}

export interface RunEntriesParams {
  runId: string;
  entries: Entry[];
  /** Running totals of dropped entries per line, present when they changed. */
  dropped?: DroppedCount[];
}

export interface Diagnostic {
  line: number;
  message: string;
  /** 0.4: how much it matters; absent means a warning, as instrumentation notes were before. */
  severity?: 'error' | 'warning' | 'hint';
  /** 0.4: 0-based UTF-16 column on the line, when the engine knows it. */
  column?: number;
  /** 0.4: who says it — the language's compiler, or the engine's own instrumentation. */
  source?: 'compiler' | 'instrumentation';
}

/**
 * The run's diagnostics; each notification replaces the list before it. 0.4:
 * may come after the `run` answer — a BEAM run sends it once, after its type
 * check, also empty.
 */
export interface RunDiagnosticsParams {
  runId: string;
  diagnostics: Diagnostic[];
}

/**
 * syntax — the code could not be parsed, so it did not run at all;
 * runtime — it threw while running.
 */
export type RunErrorKind = 'syntax' | 'runtime';

export interface RunErrorInfo {
  kind: RunErrorKind;
  name: string;
  message: string;
  /** Frames of the tab code and of what it called, for the user to read (the app's inspector); none of the engine's own. */
  stack?: string;
  /** 1-based line of the tab code where the error belongs, if it is known. */
  line?: number;
  /** 0-based UTF-16 column on that line, if it is known. */
  column?: number;
}

export interface RunErrorParams {
  runId: string;
  error: RunErrorInfo;
}

export interface CancelParams {
  id: number;
}
