import type { MessagePortMain } from 'electron';

import type { CompilerPort } from '@iskorka/engine-gleam/compiler-service';

/** A compiler port over an Electron MessagePortMain. */
export function electronCompilerPort(port: MessagePortMain): CompilerPort {
  return {
    send: (message) => port.postMessage(message),
    onMessage: (handler) => {
      port.on('message', (event) => handler(event.data));
      port.start();
    },
    onClose: (handler) => port.on('close', handler),
  };
}
