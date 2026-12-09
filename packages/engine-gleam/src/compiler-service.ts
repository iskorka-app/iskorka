import type { CompileResult, CompileTarget } from './compiler.ts';

// The one Gleam compiler of the app serves every Gleam tab
// through a port of its own. Requests are taken one at a time, about 3 ms
// each. A tab that asks again before its earlier request was taken (typing
// on while another tab compiles) gets that one cancelled: only its latest
// source is worth compiling.

export type CompilerRequest = { type: 'compile'; id: number; source: string; target: CompileTarget };

export type CompilerReply = { type: 'compiled'; id: number; result: CompileResult } | { type: 'cancelled'; id: number };

/** One end of a port between the compiler and a tab's engine host, whatever the runtime's port looks like. */
export interface CompilerPort {
  send(message: CompilerRequest | CompilerReply): void;
  onMessage(handler: (message: unknown) => void): void;
  onClose(handler: () => void): void;
}

export interface CompilerService {
  /** Serves one client: a tab's engine host. */
  connect(port: CompilerPort): void;
  /** Clients still connected; the app stops the compiler at none. */
  readonly clients: number;
}

const isRequest = (message: unknown): message is CompilerRequest =>
  typeof message === 'object' &&
  message !== null &&
  'type' in message &&
  message.type === 'compile' &&
  'id' in message &&
  typeof message.id === 'number' &&
  'source' in message &&
  typeof message.source === 'string' &&
  'target' in message &&
  (message.target === 'javascript' || message.target === 'erlang');

const isReply = (message: unknown): message is CompilerReply =>
  typeof message === 'object' &&
  message !== null &&
  'type' in message &&
  'id' in message &&
  typeof message.id === 'number' &&
  (message.type === 'cancelled' || (message.type === 'compiled' && 'result' in message));

interface Pending {
  port: CompilerPort;
  request: CompilerRequest;
}

export function createCompilerService(compile: (source: string, target: CompileTarget) => CompileResult): CompilerService {
  /** The latest request of each client not taken yet, in the order the clients asked. */
  const pending = new Map<CompilerPort, Pending>();
  let draining = false;
  let clients = 0;

  const drain = (): void => {
    draining = false;
    // Requests that arrive while one compiles wait for the next turn, so a
    // newer one from the same tab can still replace them.
    const next = pending.values().next();
    if (next.done) return;
    const { port, request } = next.value;
    pending.delete(port);
    port.send({ type: 'compiled', id: request.id, result: compile(request.source, request.target) });
    schedule();
  };
  const schedule = (): void => {
    if (draining || pending.size === 0) return;
    draining = true;
    setImmediate(drain);
  };

  return {
    connect(port) {
      clients += 1;
      port.onMessage((message) => {
        if (!isRequest(message)) return;
        const replaced = pending.get(port);
        if (replaced) port.send({ type: 'cancelled', id: replaced.request.id });
        // Deleted first so the client's place in line is its latest request's.
        pending.delete(port);
        pending.set(port, { port, request: message });
        schedule();
      });
      port.onClose(() => {
        clients -= 1;
        pending.delete(port);
      });
    },
    get clients() {
      return clients;
    },
  };
}

export const COMPILER_GONE = 'The Gleam compiler stopped before it answered';

export interface CompilerClient {
  /** The module's code and the compiler's warnings, or null when a newer request of this client replaced it. */
  compile(source: string, target?: CompileTarget): Promise<CompileResult | null>;
}

/** A tab's side of the port: requests with ids, answers matched back to them. */
export function createCompilerClient(port: CompilerPort): CompilerClient {
  let nextId = 1;
  const waiting = new Map<number, (result: CompileResult | null) => void>();
  port.onMessage((message) => {
    if (!isReply(message)) return;
    const resolve = waiting.get(message.id);
    if (!resolve) return;
    waiting.delete(message.id);
    resolve(message.type === 'compiled' ? message.result : null);
  });
  // A compiler gone mid-request is an error the tab shows, not a replaced request.
  port.onClose(() => {
    for (const resolve of waiting.values()) resolve({ ok: false, error: COMPILER_GONE, warnings: [] });
    waiting.clear();
  });
  return {
    compile(source, target = 'javascript') {
      const id = nextId;
      nextId += 1;
      return new Promise((resolve) => {
        waiting.set(id, resolve);
        port.send({ type: 'compile', id, source, target });
      });
    },
  };
}
