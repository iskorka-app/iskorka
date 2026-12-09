import { describe, expect, it } from 'vitest';

import { FrameReader, encodeFrame, stdioTransport } from '../src/stdio.ts';
import type { JsonRpcMessage } from '../src/json-rpc.ts';

const encoder = new TextEncoder();
const decoder = new TextDecoder();

const request: JsonRpcMessage = { jsonrpc: '2.0', id: 1, method: 'run', params: { runId: 'r1', code: 'IO.puts("привет")\n:ok' } };
const answer: JsonRpcMessage = { jsonrpc: '2.0', id: 1, result: { status: 'completed', durationMs: 3 } };

function collect() {
  const messages: JsonRpcMessage[] = [];
  const stray: string[] = [];
  const errors: string[] = [];
  const reader = new FrameReader({
    message: (message) => messages.push(message),
    stray: (bytes) => stray.push(decoder.decode(bytes)),
    error: (error) => errors.push(error.message),
  });
  return { reader, messages, stray, errors };
}

const join = (...parts: Uint8Array[]): Uint8Array => {
  const joined = new Uint8Array(parts.reduce((sum, part) => sum + part.byteLength, 0));
  let offset = 0;
  for (const part of parts) {
    joined.set(part, offset);
    offset += part.byteLength;
  }
  return joined;
};

describe('stdio frames', () => {
  it('should count the body in UTF-8 bytes and write compact JSON without line breaks', () => {
    const frame = decoder.decode(encodeFrame(request));
    const body = JSON.stringify(request);
    expect(frame).toBe(`Content-Length: ${encoder.encode(body).byteLength}\r\n\r\n${body}`);
    expect(body).not.toContain('\n');
    expect(decoder.decode(encodeFrame(request, '\n'))).toMatch(/^Content-Length: \d+\n\n\{/);
  });

  it('should read a frame that comes one byte at a time', () => {
    const { reader, messages, stray } = collect();
    for (const byte of encodeFrame(request)) reader.push(Uint8Array.of(byte));
    expect(messages).toEqual([request]);
    expect(stray).toEqual([]);
  });

  it('should read several frames that come in one piece', () => {
    const { reader, messages } = collect();
    reader.push(join(encodeFrame(request), encodeFrame(answer), encodeFrame(request)));
    expect(messages).toEqual([request, answer, request]);
  });

  it('should read the headers the runner writes on Windows and headers it does not know', () => {
    const { reader, messages } = collect();
    const body = JSON.stringify(answer);
    reader.push(encoder.encode(`Content-Length: ${body.length}\n\n${body}`));
    reader.push(encoder.encode(`content-length: ${body.length}\r\nContent-Type: application/vscode-jsonrpc; charset=utf-8\r\n\r\n${body}`));
    expect(messages).toEqual([answer, answer]);
  });

  it('should hand over stray output around the frames on a shared channel, even when it splits a header', () => {
    const { reader, messages, stray } = collect();
    const frame = encodeFrame(answer);
    reader.push(join(encoder.encode('<0.104.0> printed by a NIF\n'), frame.subarray(0, 7)));
    reader.push(join(frame.subarray(7), encoder.encode('trailing display\n')));
    reader.push(encodeFrame(request));
    expect(messages).toEqual([answer, request]);
    expect(stray.join('')).toBe('<0.104.0> printed by a NIF\ntrailing display\n');
  });

  it('should report a broken body and read the next frame', () => {
    const { reader, messages, errors } = collect();
    reader.push(encoder.encode('Content-Length: 5\r\n\r\n{nope'));
    reader.push(encoder.encode('Content-Length: 2\r\n\r\n{}'));
    reader.push(encodeFrame(answer));
    expect(messages).toEqual([answer]);
    expect(errors).toEqual([expect.stringContaining('not JSON'), 'frame body is not a JSON-RPC 2.0 message']);
  });

  it('should read a large frame that arrives in pieces', () => {
    const { reader, messages } = collect();
    const big: JsonRpcMessage = { jsonrpc: '2.0', method: 'run/entries', params: { text: 'é'.repeat(2_000_000) } };
    const frame = encodeFrame(big);
    for (let offset = 0; offset < frame.byteLength; offset += 65_536) reader.push(frame.subarray(offset, offset + 65_536));
    expect(messages).toEqual([big]);
  });

  it('should give what is left at the end of the stream as stray bytes', () => {
    const { reader, stray } = collect();
    reader.push(encoder.encode('Content-Length: 100\r\n\r\n{"jsonrpc"'));
    reader.end();
    expect(stray).toEqual(['{"jsonrpc"']);
  });
});

describe('stdioTransport', () => {
  it('should write frames to the engine, read its answers and close its input', () => {
    const written: Uint8Array[] = [];
    let ended = false;
    let listener: ((chunk: Uint8Array) => void) | undefined;
    const stray: string[] = [];
    const transport = stdioTransport({
      input: { write: (chunk) => written.push(chunk), end: () => (ended = true) },
      output: { on: (_event, handler) => (listener = handler) },
      headerLineBreak: '\n',
      onStray: (bytes) => stray.push(decoder.decode(bytes)),
    });
    const received: JsonRpcMessage[] = [];
    transport.onMessage((message) => received.push(message));
    transport.send(request);
    expect(decoder.decode(written[0])).toMatch(/^Content-Length: \d+\n\n/);
    listener?.(join(encoder.encode('noise'), encodeFrame(answer)));
    expect(received).toEqual([answer]);
    expect(stray).toEqual(['noise']);
    transport.close();
    expect(ended).toBe(true);
  });
});
