// Entry of the engine host of a Gleam tab, an Electron utilityProcess like the
// JS host and served by the JS engine host's code: its runs go through the
// Gleam executor, which compiles with the app's one compiler and runs the
// module in a worker. Main sends the settings with two ports, the renderer's
// and the compiler's, then the global environment variables whenever they
// change.
import type { MessagePortMain } from 'electron';
import { pathToFileURL } from 'node:url';

import { startEngineHost } from '@iskorka/engine-js/host';
import { createGleamExecutor } from '@iskorka/engine-gleam/executor';
import { loadScriptParser } from '@iskorka/engine-gleam/script-parser';
import { vendorLayout } from '@iskorka/engine-gleam/vendor';
import { electronPortTransport } from '@iskorka/engine-protocol';

import type { EngineHostMessage, GleamHostSettings } from '../shared/engine-host-settings.ts';
import { hostCompilerConnection, receivedCompilerPort } from './gleam-compiler-connection.ts';

const GLEAM_IDENTITY = { id: 'gleam', languages: ['gleam'], magicComments: { line: '//?' }, loopGuard: false };

let environment: Readonly<Record<string, string>> = {};
let started = false;
const compiler = hostCompilerConnection();

async function start(settings: GleamHostSettings, rendererPort: MessagePortMain, compilerPort: MessagePortMain): Promise<void> {
  const vendor = vendorLayout(settings.vendorRoot);
  const parser = await loadScriptParser(vendor);
  compiler.connect(receivedCompilerPort(compilerPort));
  startEngineHost(electronPortTransport(rendererPort), {
    workingDirectory: settings.workingDirectory,
    packageStoreDirectory: settings.packageStoreDirectory,
    environment: () => environment,
    identity: GLEAM_IDENTITY,
    executor: createGleamExecutor({
      runWorkerUrl: pathToFileURL(settings.runWorkerPath),
      parser,
      compile: (module) => compiler.compile(module, 'javascript'),
      vendor,
      packagesDirectory: settings.gleamPackagesDirectory,
    }),
  });
}

process.parentPort.on('message', (event: { data: EngineHostMessage; ports: MessagePortMain[] }) => {
  const message = event.data;
  if (message.type === 'environment') {
    environment = message.variables;
    return;
  }
  if (message.type === 'compiler-port') {
    compiler.connect(receivedCompilerPort(event.ports[0]));
    return;
  }
  if (message.type !== 'gleam-settings' || started) return;
  const [rendererPort, compilerPort] = event.ports;
  if (!rendererPort || !compilerPort) throw new Error('gleam-settings arrived without the renderer and compiler ports');
  started = true;
  environment = message.settings.environment;
  start(message.settings, rendererPort, compilerPort).catch((error: unknown) => {
    // A host that cannot serve its tab ends, and main tells the tab.
    console.error('the engine host of a Gleam tab did not start', error);
    process.exit(1);
  });
});
