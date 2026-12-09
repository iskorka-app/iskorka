// Entry of the engine host of an Elixir tab, an Electron utilityProcess like
// the JS host: main sends the settings with the MessagePort that leads
// straight to the renderer, then the global environment variables whenever
// they change. The host starts the BEAM runner and passes the tab's messages
// over its stdio (engine/beam-bridge.ts).
import type { MessagePortMain } from 'electron';

import { electronPortTransport } from '@iskorka/engine-protocol';

import type { EngineHostMessage } from '../shared/engine-host-settings.ts';
import { startBeamBridge } from './beam-bridge.ts';
import type { BeamBridge } from './beam-bridge.ts';

let bridge: BeamBridge | null = null;

process.parentPort.on('message', (event: { data: EngineHostMessage; ports: MessagePortMain[] }) => {
  const message = event.data;
  if (message.type === 'environment') {
    bridge?.setEnvironment(message.variables);
    return;
  }
  if (message.type !== 'beam-settings' || bridge) return;
  const [port] = event.ports;
  if (!port) throw new Error('beam-settings arrived without the renderer port');
  const { launch, unavailable, workingDirectory, environment } = message.settings;
  bridge = startBeamBridge({ client: electronPortTransport(port), launch, ...(unavailable ? { unavailable } : {}), workingDirectory, environment });
});

// The VM goes with the host: its stdin closes and it halts.
process.on('exit', () => void bridge?.close());
