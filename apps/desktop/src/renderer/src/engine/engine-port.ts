import type { RunErrorInfo } from '@iskorka/engine-protocol';

import type { Environment } from '../../../shared/drafts.ts';
import { ENGINE_PORT_MESSAGE } from '../../../shared/ipc.ts';
import type { EngineFailure, EnginePortMessage } from '../../../shared/ipc.ts';

/** How a request reaches main and how the port comes back; the window in the app, a fake in tests. */
export interface PortChannel {
  target: Pick<EventTarget, 'addEventListener' | 'removeEventListener'>;
  /** True for the messages the preload posts (window messages from the page itself). */
  isFromPreload: (event: MessageEvent) => boolean;
  connect: (draftId: string, workingDirectory: string | undefined, environment: Environment, requestId: string) => void;
}

export interface PortRequest {
  /** Resolves with the port that answers this request, never another request's. */
  port: Promise<MessagePort>;
  /** Resolves if the engine fails: instead of the port, or at any time after it. Pending as long as the engine lives. */
  failure: Promise<EngineFailure>;
  /** Stops listening for either. */
  cancel: () => void;
}

const windowChannel = (): PortChannel => ({
  target: window,
  isFromPreload: (event) => event.source === window,
  connect: (draftId, workingDirectory, environment, requestId) => window.iskorka.connectEngine(draftId, workingDirectory, environment, requestId),
});

function answers(data: unknown, requestId: string): data is EnginePortMessage {
  return typeof data === 'object' && data !== null && (data as EnginePortMessage).type === ENGINE_PORT_MESSAGE && (data as EnginePortMessage).requestId === requestId;
}

// Asks main for a draft's engine host and waits for its MessagePort. Each
// request has its own id and takes only the port that answers it: React
// StrictMode connects, disconnects and connects again at once, and when ports
// were matched by draft id the cancelled request took the one port that came,
// closed it, and the draft never ran (seen in dev mode).
export function requestEnginePort(draftId: string, workingDirectory: string | undefined, environment: Environment, channel: PortChannel = windowChannel()): PortRequest {
  const requestId = crypto.randomUUID();
  let onMessage: (event: Event) => void = () => undefined;
  const cancel = (): void => channel.target.removeEventListener('message', onMessage);
  let settleFailure: (failure: EngineFailure) => void = () => undefined;
  const failure = new Promise<EngineFailure>((resolve) => {
    settleFailure = resolve;
  });
  const port = new Promise<MessagePort>((resolve) => {
    onMessage = (event) => {
      const message = event as MessageEvent;
      if (!channel.isFromPreload(message) || !answers(message.data, requestId)) return;
      if (message.data.failure) {
        cancel();
        settleFailure(message.data.failure);
        return;
      }
      const [received] = message.ports;
      if (received) resolve(received);
    };
    channel.target.addEventListener('message', onMessage);
  });
  channel.connect(draftId, workingDirectory, environment, requestId);
  return { port, failure, cancel };
}

/** What the tab shows for an engine that failed, before it could run anything (`worked` false) or later. */
export function engineFailureError({ reason }: EngineFailure, worked: boolean): RunErrorInfo {
  return worked
    ? { kind: 'runtime', name: 'EngineStopped', message: `The engine of this tab stopped unexpectedly: ${reason}. Run the code again to restart it.` }
    : { kind: 'runtime', name: 'EngineNotStarted', message: `The engine of this tab did not start: ${reason}. Run the code again to retry.` };
}
