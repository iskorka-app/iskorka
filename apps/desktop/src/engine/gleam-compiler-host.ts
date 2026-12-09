// Entry of the app's one Gleam compiler, an Electron utilityProcess: main
// starts it with the first Gleam tab, sends the vendor folder, then a port for
// each Gleam tab's host. A port that arrives while the compiler still loads
// waits for it.
import type { MessagePortMain } from 'electron';

import { loadGleamCompiler } from '@iskorka/engine-gleam/compiler';
import { createCompilerService } from '@iskorka/engine-gleam/compiler-service';
import type { CompilerService } from '@iskorka/engine-gleam/compiler-service';
import { vendorLayout } from '@iskorka/engine-gleam/vendor';

import type { GleamCompilerMessage } from '../shared/engine-host-settings.ts';
import { electronCompilerPort } from './electron-compiler-port.ts';

let service: CompilerService | null = null;
const waiting: MessagePortMain[] = [];

process.parentPort.on('message', (event: { data: GleamCompilerMessage; ports: MessagePortMain[] }) => {
  const message = event.data;
  if (message.type === 'compiler-connect') {
    const [port] = event.ports;
    if (!port) throw new Error('compiler-connect arrived without a port');
    if (service) service.connect(electronCompilerPort(port));
    else waiting.push(port);
    return;
  }
  void loadGleamCompiler(vendorLayout(message.vendorRoot)).then((compiler) => {
    if (!compiler.usesCache) console.warn('the Gleam stdlib cache could not be read: every compile rebuilds the stdlib');
    service = createCompilerService(compiler.compile);
    for (const port of waiting.splice(0)) service.connect(electronCompilerPort(port));
  });
});
