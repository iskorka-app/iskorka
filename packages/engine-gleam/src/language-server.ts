import { spawn } from 'node:child_process';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';

// `gleam lsp` as a child process: JSON-RPC messages over its stdin and
// stdout, each after a Content-Length header. It ends by itself when its
// stdin closes, so it never outlives the app.

/** Nothing listens on the discard port: with it as the proxy, a server that wants to download fails at once. */
const NO_NETWORK_PROXY = 'http://127.0.0.1:9';
const PROXY_VARIABLE = /^(?:https?|all|no)_proxy$/i;
const HEADER_END = '\r\n\r\n';
/** The `type` of a window/showMessage that reports an error. */
const ERROR_MESSAGE_TYPE = 1;

export interface LanguageServerOptions {
  /** The native gleam. */
  gleam: string;
  /** The Gleam project it serves. */
  root: string;
  /** It ended or never started, and not by `stop()`; `reason` is its last words, if any. */
  onEnd: (reason: string) => void;
}

interface Waiting {
  resolve: (result: unknown) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
}

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;

/** The app's environment without its proxies: the editor never goes to the network. */
const offlineEnvironment = (): NodeJS.ProcessEnv => ({
  ...Object.fromEntries(Object.entries(process.env).filter(([name]) => !PROXY_VARIABLE.test(name))),
  HTTP_PROXY: NO_NETWORK_PROXY,
  HTTPS_PROXY: NO_NETWORK_PROXY,
});

export class LanguageServer {
  readonly #process: ChildProcessWithoutNullStreams;
  readonly #ended: Promise<void>;
  readonly #waiting = new Map<number, Waiting>();
  #received = Buffer.alloc(0);
  #nextId = 1;
  #stopping = false;
  #isEnded = false;
  #lastError: string | undefined;

  constructor(options: LanguageServerOptions) {
    this.#process = spawn(options.gleam, ['lsp'], { cwd: options.root, env: offlineEnvironment(), stdio: 'pipe', windowsHide: true });
    this.#process.stdout.on('data', (chunk: Buffer) => this.#receive(chunk));
    this.#process.stderr.on('data', (chunk: Buffer) => {
      this.#lastError = chunk.toString();
    });
    // Written to a server that has just died: its end says what there is to say.
    this.#process.stdin.on('error', (error) => {
      this.#lastError ??= error.message;
    });
    this.#ended = new Promise((resolve) => {
      const end = (reason: string): void => {
        if (this.#isEnded) return;
        this.#isEnded = true;
        const said = this.#lastError === undefined ? reason : `${reason}: ${this.#lastError.trim()}`;
        for (const { reject, timer } of this.#waiting.values()) {
          clearTimeout(timer);
          reject(new Error(said));
        }
        this.#waiting.clear();
        if (!this.#stopping) options.onEnd(said);
        resolve();
      };
      this.#process.once('error', (error) => end(`the Gleam language server did not start (${error.message})`));
      this.#process.once('exit', (code, signal) => end(`the Gleam language server ended (${signal ?? `code ${code}`})`));
    });
  }

  /** The last error the server showed: why it answers nothing. */
  get lastError(): string | undefined {
    return this.#lastError;
  }

  /** The result of a request; rejects when the server ends first, or gives no answer in time and is ended for it. */
  request(method: string, params: unknown, timeoutMs: number): Promise<unknown> {
    if (this.#isEnded) return Promise.reject(new Error('the Gleam language server has ended'));
    const id = this.#nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#lastError = `no answer to ${method} in ${timeoutMs} ms`;
        this.#process.kill('SIGKILL');
      }, timeoutMs);
      this.#waiting.set(id, { resolve, reject, timer });
      this.#send({ id, method, params });
    });
  }

  notify(method: string, params: unknown): void {
    if (!this.#isEnded) this.#send({ method, params });
  }

  /** Ends the server; settles once its process is gone and holds no file. */
  stop(): Promise<void> {
    this.#stopping = true;
    if (!this.#isEnded) this.#process.kill();
    return this.#ended;
  }

  #send(message: Record<string, unknown>): void {
    const body = Buffer.from(JSON.stringify({ jsonrpc: '2.0', ...message }));
    this.#process.stdin.write(Buffer.concat([Buffer.from(`Content-Length: ${body.length}${HEADER_END}`), body]));
  }

  #receive(chunk: Buffer): void {
    this.#received = Buffer.concat([this.#received, chunk]);
    for (;;) {
      const headerEnd = this.#received.indexOf(HEADER_END);
      if (headerEnd === -1) return;
      const length = Number(/Content-Length: (\d+)/i.exec(this.#received.toString('latin1', 0, headerEnd))?.[1]);
      const start = headerEnd + HEADER_END.length;
      if (!Number.isInteger(length)) {
        this.#lastError = 'a message without its length';
        this.#process.kill('SIGKILL');
        return;
      }
      if (this.#received.length < start + length) return;
      const message: unknown = JSON.parse(this.#received.toString('utf8', start, start + length));
      this.#received = this.#received.subarray(start + length);
      if (isObject(message)) this.#handle(message);
    }
  }

  #handle(message: Record<string, unknown>): void {
    const { id, method, params } = message;
    if (typeof method === 'string') {
      // A request of the server (a progress token) only wants to hear that it arrived.
      if (id !== undefined) this.#send({ id, result: null });
      if (method === 'window/showMessage' && isObject(params) && params.type === ERROR_MESSAGE_TYPE) this.#lastError = String(params.message);
      return;
    }
    if (typeof id !== 'number') return;
    const waiting = this.#waiting.get(id);
    if (!waiting) return;
    this.#waiting.delete(id);
    clearTimeout(waiting.timer);
    waiting.resolve(message.error === undefined ? message.result : null);
  }
}
