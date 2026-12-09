// Entry of the installer process (an Electron utilityProcess, one per app):
// settings first, then install, remove, list, search and version requests
// from main, each answered on its own; the app's environment variables
// arrive again whenever they change.
import { net } from 'electron';

import { createPackageHost } from '@iskorka/engine-js/package-host';
import type { PackageHost, PackageHostMessage } from '@iskorka/engine-js/package-host';

let host: PackageHost | undefined;

process.parentPort.on('message', (event: { data: PackageHostMessage }) => {
  const message = event.data;
  if (message.type === 'settings') {
    host = createPackageHost(message.settings);
    return;
  }
  if (!host) throw new Error('package host got a message before its settings');
  if (message.type === 'environment') {
    host.setEnvironment(message.variables);
    return;
  }
  // With no network at all, npm would retry for most of a minute before the
  // download cache; the system knows at once.
  void host.handle(message, net.isOnline() ? {} : { offline: true }).then((reply) => process.parentPort.postMessage(reply));
});
