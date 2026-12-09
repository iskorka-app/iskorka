// Minimal JSON-RPC 2.0 over an abstract transport (LSP-style framing is the
// transport's job). Messages are plain objects: MessagePorts clone them, a
// future stdio transport serializes them.

export type RequestId = number;

export interface JsonRpcRequest {
  jsonrpc: '2.0';
  id: RequestId;
  method: string;
  params?: unknown;
}

export interface JsonRpcNotification {
  jsonrpc: '2.0';
  method: string;
  params?: unknown;
}

export interface JsonRpcError {
  code: number;
  message: string;
  data?: unknown;
}

export interface JsonRpcResponse {
  jsonrpc: '2.0';
  id: RequestId;
  result?: unknown;
  error?: JsonRpcError;
}

export type JsonRpcMessage = JsonRpcRequest | JsonRpcNotification | JsonRpcResponse;

export const ErrorCodes = {
  methodNotFound: -32601,
  internalError: -32603,
  /** value/expand: the handle belongs to a run whose values are gone (replaced, stopped or crashed). */
  valueExpired: -32001,
  /** 0.4: the engine cannot run here (no usable Elixir for the BEAM engine); the message says why. */
  engineUnavailable: -32002,
} as const;

export interface Transport {
  send: (message: JsonRpcMessage) => void;
  onMessage: (handler: (message: JsonRpcMessage) => void) => void;
  close: () => void;
}

export class ResponseError extends Error {
  readonly code: number;

  constructor(code: number, message: string) {
    super(message);
    this.name = 'ResponseError';
    this.code = code;
  }
}

export interface RequestContext {
  id: RequestId;
}

export interface SentRequest<Result> {
  id: RequestId;
  result: Promise<Result>;
}

export interface Connection {
  sendRequest: <Result>(method: string, params?: unknown) => SentRequest<Result>;
  sendNotification: (method: string, params?: unknown) => void;
  onRequest: <Params, Result>(method: string, handler: (params: Params, context: RequestContext) => Result | Promise<Result>) => void;
  onNotification: <Params>(method: string, handler: (params: Params) => void) => void;
  dispose: () => void;
}

interface PendingRequest {
  resolve: (result: unknown) => void;
  reject: (error: Error) => void;
}

function isRequest(message: JsonRpcMessage): message is JsonRpcRequest {
  return 'method' in message && 'id' in message;
}

function isNotification(message: JsonRpcMessage): message is JsonRpcNotification {
  return 'method' in message && !('id' in message);
}

export function createConnection(transport: Transport): Connection {
  let nextId = 1;
  let disposed = false;
  const pending = new Map<RequestId, PendingRequest>();
  const requestHandlers = new Map<string, (params: unknown, context: RequestContext) => unknown>();
  const notificationHandlers = new Map<string, (params: unknown) => void>();

  const respond = (id: RequestId, outcome: { result: unknown } | { error: JsonRpcError }): void => {
    if (!disposed) transport.send({ jsonrpc: '2.0', id, ...outcome });
  };

  const handleRequest = (request: JsonRpcRequest): void => {
    const handler = requestHandlers.get(request.method);
    if (!handler) {
      respond(request.id, { error: { code: ErrorCodes.methodNotFound, message: `unknown method ${request.method}` } });
      return;
    }
    Promise.resolve()
      .then(() => handler(request.params, { id: request.id }))
      .then(
        (result) => respond(request.id, { result: result ?? null }),
        (error: unknown) => {
          const code = error instanceof ResponseError ? error.code : ErrorCodes.internalError;
          respond(request.id, { error: { code, message: error instanceof Error ? error.message : String(error) } });
        },
      );
  };

  transport.onMessage((message) => {
    if (isRequest(message)) handleRequest(message);
    else if (isNotification(message)) notificationHandlers.get(message.method)?.(message.params);
    else {
      const request = pending.get(message.id);
      if (!request) return;
      pending.delete(message.id);
      if (message.error) request.reject(new ResponseError(message.error.code, message.error.message));
      else request.resolve(message.result);
    }
  });

  return {
    sendRequest<Result>(method: string, params?: unknown): SentRequest<Result> {
      const id = nextId++;
      const result = new Promise<Result>((resolve, reject) => {
        pending.set(id, { resolve: resolve as (result: unknown) => void, reject });
      });
      transport.send({ jsonrpc: '2.0', id, method, params });
      return { id, result };
    },
    sendNotification(method, params) {
      if (!disposed) transport.send({ jsonrpc: '2.0', method, params });
    },
    onRequest(method, handler) {
      requestHandlers.set(method, handler as (params: unknown, context: RequestContext) => unknown);
    },
    onNotification(method, handler) {
      notificationHandlers.set(method, handler as (params: unknown) => void);
    },
    dispose() {
      disposed = true;
      for (const request of pending.values()) request.reject(new Error('connection disposed'));
      pending.clear();
      transport.close();
    },
  };
}
