import { describe, expect, it } from 'vitest';

import { engineFailureError, requestEnginePort } from '../src/renderer/src/engine/engine-port.ts';
import type { PortChannel } from '../src/renderer/src/engine/engine-port.ts';
import { ENGINE_PORT_MESSAGE } from '../src/shared/ipc.ts';

function fakeChannel(): PortChannel & { target: EventTarget; requests: string[] } {
  const requests: string[] = [];
  return { target: new EventTarget(), isFromPreload: () => true, connect: (_draftId, _folder, _environment, requestId) => requests.push(requestId), requests };
}

function answer(channel: { target: EventTarget }, requestId: string): MessagePort {
  const { port1, port2 } = new MessageChannel();
  channel.target.dispatchEvent(new MessageEvent('message', { data: { type: ENGINE_PORT_MESSAGE, draftId: 'draft', requestId }, ports: [port1] }));
  port2.close();
  return port1;
}

function fail(channel: { target: EventTarget }, requestId: string, reason: string): void {
  channel.target.dispatchEvent(new MessageEvent('message', { data: { type: ENGINE_PORT_MESSAGE, draftId: 'draft', requestId, failure: { reason } } }));
}

/** Whether the promise settled by now, without waiting for it. */
async function isSettled(promise: Promise<unknown>): Promise<boolean> {
  let settled = false;
  void promise.then(() => {
    settled = true;
  });
  await new Promise((resolve) => setTimeout(resolve, 0));
  return settled;
}

describe('requestEnginePort', () => {
  it('should give the port to the request it answers, not to a cancelled one for the same draft', async () => {
    // React StrictMode: connect, disconnect, connect again; only the second host answers.
    const channel = fakeChannel();
    const cancelled = requestEnginePort('draft', undefined, 'node', channel);
    cancelled.cancel();
    const live = requestEnginePort('draft', undefined, 'node', channel);
    const port = answer(channel, channel.requests[1] as string);
    await expect(live.port).resolves.toBe(port);
    expect(await isSettled(cancelled.port)).toBe(false);
    port.close();
  });

  it('should ignore a port that answers another request', async () => {
    const channel = fakeChannel();
    const request = requestEnginePort('draft', undefined, 'node', channel);
    answer(channel, 'someone-else').close();
    expect(await isSettled(request.port)).toBe(false);
  });

  it('should tell the request that its engine did not start', async () => {
    const channel = fakeChannel();
    const request = requestEnginePort('draft', undefined, 'node', channel);
    fail(channel, channel.requests[0] as string, 'no such folder');
    await expect(request.failure).resolves.toEqual({ reason: 'no such folder' });
    expect(await isSettled(request.port)).toBe(false);
  });

  it('should tell the request when its engine dies after the port came', async () => {
    const channel = fakeChannel();
    const request = requestEnginePort('draft', undefined, 'node', channel);
    const port = answer(channel, channel.requests[0] as string);
    await expect(request.port).resolves.toBe(port);
    fail(channel, channel.requests[0] as string, 'its process ended (code 9)');
    await expect(request.failure).resolves.toEqual({ reason: 'its process ended (code 9)' });
    port.close();
  });

  it('should ignore the failure of another request, and any once cancelled', async () => {
    const channel = fakeChannel();
    const cancelled = requestEnginePort('draft', undefined, 'node', channel);
    cancelled.cancel();
    const live = requestEnginePort('draft', undefined, 'node', channel);
    fail(channel, channel.requests[0] as string, 'replaced');
    expect(await isSettled(cancelled.failure)).toBe(false);
    expect(await isSettled(live.failure)).toBe(false);
  });
});

describe('engineFailureError', () => {
  it('should say an engine did not start, why, and how to retry', () => {
    expect(engineFailureError({ reason: 'no such folder' }, false)).toEqual({
      kind: 'runtime',
      name: 'EngineNotStarted',
      message: 'The engine of this tab did not start: no such folder. Run the code again to retry.',
    });
  });

  it('should say an engine that worked stopped, and how to restart it', () => {
    expect(engineFailureError({ reason: 'its process ended (code 9)' }, true)).toEqual({
      kind: 'runtime',
      name: 'EngineStopped',
      message: 'The engine of this tab stopped unexpectedly: its process ended (code 9). Run the code again to restart it.',
    });
  });
});
