// Entry of the app's one Gleam compiler, an Electron utilityProcess: main
// starts it with the first Gleam tab, sends the vendor folder and the package
// store, then a port for each Gleam tab's host. A port that arrives while the
// compiler still loads waits for it. After a change of the installed packages
// main asks it to read them again and waits for its answer before the tabs
// run again, so none compiles with the old set.
import type { MessagePortMain } from 'electron';

import { loadGleamCompiler } from '@iskorka/engine-gleam/compiler';
import type { GleamCompiler } from '@iskorka/engine-gleam/compiler';
import { createCompilerService } from '@iskorka/engine-gleam/compiler-service';
import type { CompilerService } from '@iskorka/engine-gleam/compiler-service';
import { vendorLayout } from '@iskorka/engine-gleam/vendor';

import type { GleamCompilerMessage, GleamCompilerReply } from '../shared/engine-host-settings.ts';
import { electronCompilerPort } from './electron-compiler-port.ts';

let service: CompilerService | null = null;
let loading: Promise<GleamCompiler> | undefined;
const waiting: MessagePortMain[] = [];

/** Why the installed packages would not load, if they would not; said in the log too. */
const packagesFailure = (compiler: GleamCompiler): string | undefined => {
  const failure = compiler.packagesFailure('javascript');
  if (failure !== undefined) console.warn(`the installed Gleam packages would not load; tabs have the vendored libraries alone:\n${failure}`);
  return failure;
};

process.parentPort.on('message', (event: { data: GleamCompilerMessage; ports: MessagePortMain[] }) => {
  const message = event.data;
  if (message.type === 'compiler-connect') {
    const [port] = event.ports;
    if (!port) throw new Error('compiler-connect arrived without a port');
    if (service) service.connect(electronCompilerPort(port));
    else waiting.push(port);
    return;
  }
  if (message.type === 'compiler-reload-packages') {
    // A compiler still loading reads the packages as they are now.
    void loading?.then((compiler) => {
      compiler.reloadPackages();
      const failure = packagesFailure(compiler);
      const reply: GleamCompilerReply = { type: 'packages-reloaded', id: message.id, ...(failure === undefined ? {} : { failure }) };
      process.parentPort.postMessage(reply);
    });
    return;
  }
  loading = loadGleamCompiler(vendorLayout(message.vendorRoot), { packages: message.packagesRoot });
  const load = loading.then((compiler) => {
    if (!compiler.usesCache) console.warn('the Gleam stdlib cache could not be read: every compile rebuilds the stdlib');
    packagesFailure(compiler);
    service = createCompilerService(compiler.compile);
    for (const port of waiting.splice(0)) service.connect(electronCompilerPort(port));
    const reply: GleamCompilerReply = { type: 'compiler-ready' };
    process.parentPort.postMessage(reply);
  });
  // One that cannot load serves nobody: its end tells main and the tabs.
  load.catch((error: unknown) => {
    console.error('the Gleam compiler did not load', error);
    process.exit(1);
  });
});
