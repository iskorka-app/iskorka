import type { JsonRpcMessage, Transport } from './json-rpc.ts';

// Three MessagePort flavours carry the protocol: Node worker_threads ports
// (tests), Electron MessagePortMain (utility process) and DOM ports (renderer).
// They differ only in how a message arrives.

export interface NodeMessagePortLike {
  postMessage: (message: unknown) => void;
  on: (event: 'message', listener: (data: unknown) => void) => unknown;
  close: () => void;
}

export interface ElectronMessagePortLike {
  postMessage: (message: unknown) => void;
  on: (event: 'message', listener: (event: { data: unknown }) => void) => unknown;
  start: () => void;
  close: () => void;
}

export interface DomMessagePortLike {
  postMessage: (message: unknown) => void;
  onmessage: ((event: MessageEvent) => void) | null;
  close: () => void;
}

export function nodePortTransport(port: NodeMessagePortLike): Transport {
  return {
    send: (message) => port.postMessage(message),
    onMessage: (handler) => {
      port.on('message', (data) => handler(data as JsonRpcMessage));
    },
    close: () => port.close(),
  };
}

export function electronPortTransport(port: ElectronMessagePortLike): Transport {
  return {
    send: (message) => port.postMessage(message),
    onMessage: (handler) => {
      port.on('message', (event) => handler(event.data as JsonRpcMessage));
      port.start();
    },
    close: () => port.close(),
  };
}

export function domPortTransport(port: DomMessagePortLike): Transport {
  return {
    send: (message) => port.postMessage(message),
    onMessage: (handler) => {
      // Assigning onmessage also starts the port.
      port.onmessage = (event) => handler(event.data as JsonRpcMessage);
    },
    close: () => port.close(),
  };
}
