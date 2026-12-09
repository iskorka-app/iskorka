import { MessageChannel } from 'node:worker_threads';
import { afterEach, describe, expect, it } from 'vitest';

import { ErrorCodes, ResponseError, createConnection, nodePortTransport } from '../src/index.ts';
import type { Connection } from '../src/index.ts';

let connections: Connection[] = [];

function connectedPair(): [Connection, Connection] {
  const { port1, port2 } = new MessageChannel();
  const pair: [Connection, Connection] = [createConnection(nodePortTransport(port1)), createConnection(nodePortTransport(port2))];
  connections.push(...pair);
  return pair;
}

afterEach(() => {
  for (const connection of connections) connection.dispose();
  connections = [];
});

describe('JSON-RPC connection', () => {
  it('should answer a request with the handler result', async () => {
    const [client, server] = connectedPair();
    server.onRequest('sum', (params: { a: number; b: number }) => params.a + params.b);
    await expect(client.sendRequest<number>('sum', { a: 1, b: 2 }).result).resolves.toBe(3);
  });

  it('should reject with the error code of a failing handler', async () => {
    const [client, server] = connectedPair();
    server.onRequest('fail', () => {
      throw new ResponseError(42, 'nope');
    });
    await expect(client.sendRequest('fail').result).rejects.toMatchObject({ code: 42, message: 'nope' });
  });

  it('should reject an unknown method', async () => {
    const [client] = connectedPair();
    await expect(client.sendRequest('missing').result).rejects.toMatchObject({ code: ErrorCodes.methodNotFound });
  });

  it('should deliver notifications in order', async () => {
    const [client, server] = connectedPair();
    const received: number[] = [];
    const done = new Promise<void>((resolve) => {
      client.onNotification('tick', (params: { n: number }) => {
        received.push(params.n);
        if (params.n === 3) resolve();
      });
    });
    for (const n of [1, 2, 3]) server.sendNotification('tick', { n });
    await done;
    expect(received).toEqual([1, 2, 3]);
  });

  it('should let a slow request finish after a later notification arrives', async () => {
    const [client, server] = connectedPair();
    let release: () => void = () => undefined;
    server.onRequest('slow', () => new Promise<string>((resolve) => (release = () => resolve('done'))));
    server.onNotification('release', () => release());
    const request = client.sendRequest<string>('slow');
    client.sendNotification('release');
    await expect(request.result).resolves.toBe('done');
  });
});
