import type { JsonRpcMessage, Transport } from './json-rpc.ts';

// The protocol over a process's byte streams (protocol 0.4, for engines that
// run as their own process: the BEAM runner). Each message is a frame:
// `Content-Length: N` headers in ASCII, an empty line, then N bytes of compact
// JSON in UTF-8, as LSP does. Requests go to the engine's stdin, answers come
// from a channel of their own (fd 3; on Windows fd 1, see docs/protocol).
//
// Plain bytes (Uint8Array, TextEncoder) rather than Node buffers, so the
// module loads anywhere the protocol package does.

const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true });

const HEADER_NAME = 'content-length:';
/** Far above any frame the engines send; a larger length means a broken stream, not a message. */
const MAX_FRAME_BYTES = 256 * 1024 * 1024;
/** Headers longer than this are not headers: the reader drops them as stray bytes. */
const MAX_HEADER_BYTES = 1024;

/**
 * `\r\n` as LSP writes it. On Windows the BEAM runner's stdin turns `\r\n`
 * into `\n` piece by piece, so the host writes headers with `\n` only there.
 */
export type HeaderLineBreak = '\r\n' | '\n';

export function encodeFrame(message: JsonRpcMessage, lineBreak: HeaderLineBreak = '\r\n'): Uint8Array {
  // JSON.stringify escapes line breaks inside strings: the body has none of its own.
  const body = encoder.encode(JSON.stringify(message));
  const header = encoder.encode(`Content-Length: ${body.byteLength}${lineBreak}${lineBreak}`);
  const frame = new Uint8Array(header.byteLength + body.byteLength);
  frame.set(header, 0);
  frame.set(body, header.byteLength);
  return frame;
}

export interface FrameReaderEvents {
  message: (message: JsonRpcMessage) => void;
  /**
   * Bytes outside any frame. A channel shared with raw output (fd 1 on
   * Windows) carries some: `:erlang.display` and C `printf` write to it.
   */
  stray: (bytes: Uint8Array) => void;
  /** A frame whose body is not a JSON-RPC message; the reader goes on with the next one. */
  error: (error: Error) => void;
}

function lowerAscii(byte: number): number {
  return byte >= 0x41 && byte <= 0x5a ? byte + 0x20 : byte;
}

/** Where `Content-Length:` starts (any case), or -1. */
function headerStart(bytes: Uint8Array, from: number): number {
  const first = HEADER_NAME.charCodeAt(0);
  for (let index = from; index + HEADER_NAME.length <= bytes.byteLength; index += 1) {
    if (lowerAscii(bytes[index] ?? 0) !== first) continue;
    let matches = true;
    for (let offset = 1; offset < HEADER_NAME.length; offset += 1) {
      if (lowerAscii(bytes[index + offset] ?? 0) !== HEADER_NAME.charCodeAt(offset)) {
        matches = false;
        break;
      }
    }
    if (matches) return index;
  }
  return -1;
}

/** The end of the headers that start at `start`: the index after the empty line, or -1 while it has not come. */
function headersEnd(bytes: Uint8Array, start: number): number {
  for (let index = start; index < bytes.byteLength; index += 1) {
    if (bytes[index] !== 0x0a) continue;
    // A line break, then either another one (\n\n) or \r\n (\n\r\n).
    if (bytes[index + 1] === 0x0a) return index + 2;
    if (bytes[index + 1] === 0x0d && bytes[index + 2] === 0x0a) return index + 3;
  }
  return -1;
}

/**
 * Reads frames from a byte stream that arrives in pieces of any size: a frame
 * may come split over many pieces, and one piece may hold several frames.
 * Bytes before a frame's header go to `stray`, so one garbled byte cannot
 * stop the channel.
 */
export class FrameReader {
  private pending: Uint8Array[] = [];
  private pendingBytes = 0;
  /** The body length of the frame being read, once its headers are in. */
  private bodyBytes: number | null = null;
  private readonly events: FrameReaderEvents;

  constructor(events: FrameReaderEvents) {
    this.events = events;
  }

  push(chunk: Uint8Array): void {
    if (chunk.byteLength === 0) return;
    this.pending.push(chunk);
    this.pendingBytes += chunk.byteLength;
    this.drain();
  }

  /** Whatever is left when the stream ends: an unfinished frame or stray bytes. */
  end(): void {
    if (this.pendingBytes > 0) this.events.stray(this.take(this.pendingBytes));
    this.bodyBytes = null;
  }

  private drain(): void {
    for (;;) {
      if (this.bodyBytes === null) {
        if (!this.readHeaders()) return;
      }
      const bodyBytes = this.bodyBytes;
      if (bodyBytes === null || this.pendingBytes < bodyBytes) return;
      this.bodyBytes = null;
      this.deliver(this.take(bodyBytes));
    }
  }

  /** True once a frame's headers are read and its body length is known. */
  private readHeaders(): boolean {
    const bytes = this.flatten();
    const start = headerStart(bytes, 0);
    if (start < 0) {
      // Keep a tail that could be the start of a header split over two pieces.
      const keep = Math.min(bytes.byteLength, HEADER_NAME.length - 1);
      if (bytes.byteLength > keep) this.events.stray(this.take(bytes.byteLength - keep));
      return false;
    }
    if (start > 0) this.events.stray(this.take(start));
    const headers = this.flatten();
    const end = headersEnd(headers, 0);
    if (end < 0) {
      if (headers.byteLength > MAX_HEADER_BYTES) this.events.stray(this.take(HEADER_NAME.length));
      return false;
    }
    const text = new TextDecoder('latin1').decode(headers.subarray(0, end));
    const length = /content-length:\s*(\d+)/i.exec(text)?.[1];
    const bodyBytes = length === undefined ? NaN : Number(length);
    this.take(end);
    if (!Number.isSafeInteger(bodyBytes) || bodyBytes > MAX_FRAME_BYTES) {
      this.events.error(new Error(`bad frame header: ${JSON.stringify(text.trim())}`));
      return this.pendingBytes > 0 && this.readHeaders();
    }
    this.bodyBytes = bodyBytes;
    return true;
  }

  private deliver(body: Uint8Array): void {
    let message: unknown;
    try {
      message = JSON.parse(decoder.decode(body));
    } catch (error) {
      this.events.error(new Error(`frame body is not JSON: ${error instanceof Error ? error.message : String(error)}`));
      return;
    }
    if (typeof message !== 'object' || message === null || (message as { jsonrpc?: unknown }).jsonrpc !== '2.0') {
      this.events.error(new Error('frame body is not a JSON-RPC 2.0 message'));
      return;
    }
    this.events.message(message as JsonRpcMessage);
  }

  /** The pending pieces as one array, joined only when there is more than one. */
  private flatten(): Uint8Array {
    if (this.pending.length === 1) return this.pending[0] ?? new Uint8Array(0);
    const joined = new Uint8Array(this.pendingBytes);
    let offset = 0;
    for (const piece of this.pending) {
      joined.set(piece, offset);
      offset += piece.byteLength;
    }
    this.pending = this.pendingBytes > 0 ? [joined] : [];
    return joined;
  }

  /** Removes and returns the first `count` pending bytes. */
  private take(count: number): Uint8Array {
    const bytes = this.flatten();
    const taken = bytes.slice(0, count);
    const rest = bytes.subarray(count);
    this.pending = rest.byteLength > 0 ? [rest] : [];
    this.pendingBytes = rest.byteLength;
    return taken;
  }
}

/** What the transport writes to: the engine's stdin. */
export interface ByteSinkLike {
  write: (chunk: Uint8Array) => unknown;
  end: () => unknown;
}

/** What it reads answers from: the engine's protocol channel. */
export interface ByteSourceLike {
  on: (event: 'data', listener: (chunk: Uint8Array) => void) => unknown;
}

export interface StdioTransportOptions {
  input: ByteSinkLike;
  output: ByteSourceLike;
  headerLineBreak?: HeaderLineBreak;
  /** Bytes outside frames, such as library output on a shared channel. Dropped when absent. */
  onStray?: (bytes: Uint8Array) => void;
  /** A frame that could not be read. Dropped when absent. */
  onFrameError?: (error: Error) => void;
}

export function stdioTransport({ input, output, headerLineBreak = '\r\n', onStray, onFrameError }: StdioTransportOptions): Transport {
  return {
    send: (message) => input.write(encodeFrame(message, headerLineBreak)),
    onMessage: (handler) => {
      const reader = new FrameReader({
        message: handler,
        stray: (bytes) => onStray?.(bytes),
        error: (error) => onFrameError?.(error),
      });
      output.on('data', (chunk) => reader.push(chunk));
    },
    close: () => input.end(),
  };
}
