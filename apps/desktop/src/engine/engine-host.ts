// Entry of the per-tab engine host (an Electron utilityProcess). The main
// process sends the host settings with the MessagePort that leads straight to
// the renderer, so runs never pass through main; later it sends the global
// environment variables whenever they change. A Browser host runs the code in
// the draft's page and asks main for a fresh document per run.
import type { MessagePortMain } from 'electron';
import { pathToFileURL } from 'node:url';

import { startEngineHost } from '@iskorka/engine-js/host';
import { createPageExecutor } from '@iskorka/engine-js/page-executor';
import type { PageConnection, PageLink } from '@iskorka/engine-js/page-executor';
import type { PageOutbound } from '@iskorka/engine-js/page-runtime';
import { electronPortTransport } from '@iskorka/engine-protocol';

import type { EngineHostMessage, PageRequest } from '../shared/engine-host-settings.ts';
import { RUNNER_DEPS_PATH } from '../shared/runner.ts';

// esbuild read its executable's path while it loaded (a packaged app's main
// sets it, main/engine-hosts.ts). The tab code gets a copy of this
// environment, and an esbuild it installs itself would take that executable
// and refuse it for another version.
delete process.env.ESBUILD_BINARY_PATH;

let environment: Readonly<Record<string, string>> = {};
let nextPageRequest = 1;
const pageRequests = new Map<number, { resolve: (port: MessagePortMain | undefined) => void; reject: (error: Error) => void }>();

function askForPage(action: PageRequest['action']): Promise<MessagePortMain | undefined> {
  const id = nextPageRequest;
  nextPageRequest += 1;
  return new Promise((resolve, reject) => {
    pageRequests.set(id, { resolve, reject });
    const request: PageRequest = { type: 'page', id, action };
    process.parentPort.postMessage(request);
  });
}

function pageConnection(port: MessagePortMain): PageConnection {
  port.start();
  return {
    send: (message) => port.postMessage(message),
    onMessage: (listener) => port.on('message', (event: { data: PageOutbound }) => listener(event.data)),
    close: () => port.close(),
  };
}

const pageLink: PageLink = {
  freshPage: async () => {
    const port = await askForPage('fresh');
    if (!port) throw new Error('main answered a fresh page without a port');
    return pageConnection(port);
  },
  reset: async () => {
    await askForPage('reset');
  },
};

process.parentPort.on('message', (event: { data: EngineHostMessage; ports: MessagePortMain[] }) => {
  const message = event.data;
  if (message.type === 'environment') {
    environment = message.variables;
    return;
  }
  if (message.type === 'page') {
    const pending = pageRequests.get(message.id);
    pageRequests.delete(message.id);
    if (message.error !== undefined) pending?.reject(new Error(message.error));
    else pending?.resolve(event.ports[0]);
    return;
  }
  // The host of an Elixir tab is another entry (beam-host.ts).
  if (message.type !== 'settings') return;
  const [port] = event.ports;
  if (!port) throw new Error('engine host started without a MessagePort');
  const { settings } = message;
  environment = settings.environment;
  const shared = {
    workingDirectory: settings.workingDirectory,
    packageStoreDirectory: settings.packageStoreDirectory,
    // Read at each run, so a change shows up in the next run of every tab.
    environment: () => environment,
  };
  startEngineHost(
    electronPortTransport(port),
    settings.runsIn === 'node'
      ? { ...shared, runWorkerUrl: pathToFileURL(settings.runWorkerPath) }
      : {
          ...shared,
          executor: createPageExecutor(
            pageLink,
            {
              workingDirectory: settings.workingDirectory,
              packageStoreDirectory: settings.packageStoreDirectory,
              cacheDirectory: settings.browserDepsDirectory,
              bundleUrl: (folder, file) => `${RUNNER_DEPS_PATH}${folder}/${file}`,
            },
            { nodeAccess: settings.runsIn === 'browser-node' },
          ),
        },
  );
});
