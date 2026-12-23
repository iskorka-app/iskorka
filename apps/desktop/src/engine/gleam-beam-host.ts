// Entry of the engine host of a Gleam tab on the BEAM, an Electron
// utilityProcess like the Elixir host: main sends the settings with two ports,
// the renderer's and the app's Gleam compiler's, then the global environment
// variables whenever they change, and a port to a new compiler if the old one
// died. The host compiles each run and has the BEAM runner run it
// (engine/gleam-beam-bridge.ts).
import type { MessagePortMain } from 'electron';

import { watchBeamPackages } from '@iskorka/engine-gleam/beam-packages';
import { readVendorLabels } from '@iskorka/engine-gleam/record-labels';
import { loadScriptParser } from '@iskorka/engine-gleam/script-parser';
import { vendorLayout } from '@iskorka/engine-gleam/vendor';
import { electronPortTransport } from '@iskorka/engine-protocol';

import type { EngineHostMessage, GleamBeamHostSettings } from '../shared/engine-host-settings.ts';
import type { BeamBridge } from './beam-bridge.ts';
import { startGleamBeamBridge } from './gleam-beam-bridge.ts';
import { hostCompilerConnection, receivedCompilerPort } from './gleam-compiler-connection.ts';

let bridge: BeamBridge | null = null;
let started = false;
/** Variables that changed while the host was starting. */
let environment: Readonly<Record<string, string>> | null = null;
const compiler = hostCompilerConnection();

async function start(settings: GleamBeamHostSettings, rendererPort: MessagePortMain, compilerPort: MessagePortMain): Promise<void> {
  compiler.connect(receivedCompilerPort(compilerPort));
  const vendor = vendorLayout(settings.vendorRoot);
  const parser = await loadScriptParser(vendor);
  const { launch, unavailable, workingDirectory } = settings;
  bridge = startGleamBeamBridge({
    client: electronPortTransport(rendererPort),
    launch,
    ...(unavailable ? { unavailable } : {}),
    workingDirectory,
    environment: environment ?? settings.environment,
    parser,
    compile: compiler.compile,
    labels: readVendorLabels(vendor),
    packages: watchBeamPackages(settings.gleamPackagesRoot, parser),
  });
}

process.parentPort.on('message', (event: { data: EngineHostMessage; ports: MessagePortMain[] }) => {
  const message = event.data;
  if (message.type === 'environment') {
    environment = message.variables;
    bridge?.setEnvironment(message.variables);
    return;
  }
  if (message.type === 'compiler-port') {
    compiler.connect(receivedCompilerPort(event.ports[0]));
    return;
  }
  if (message.type !== 'gleam-beam-settings' || started) return;
  const [rendererPort, compilerPort] = event.ports;
  if (!rendererPort || !compilerPort) throw new Error('gleam-beam-settings arrived without the renderer and compiler ports');
  started = true;
  start(message.settings, rendererPort, compilerPort).catch((error: unknown) => {
    // A host that cannot serve its tab ends, and main tells the tab.
    console.error('the engine host of a Gleam tab did not start', error);
    process.exit(1);
  });
});

// The VM goes with the host: its stdin closes and it halts.
process.on('exit', () => void bridge?.close());
