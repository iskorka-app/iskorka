import { describe, expect, it } from 'vitest';

import { requestEnginePort } from '../src/renderer/src/engine/engine-port.ts';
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
});
