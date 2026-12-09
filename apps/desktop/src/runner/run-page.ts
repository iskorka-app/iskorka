// Entry of a run's document in the Browser environment's page, built for
// the page by build/runner-page.ts. It lives in the iframe the top document
// makes for each run (frame-host.ts), waits for the port to the engine host
// the top document hands it, then runs the one run of this document
// (engine-js page-runtime.ts).
import { nodeImportMap } from '@iskorka/engine-js/node-imports';
import { startPageRuntime } from '@iskorka/engine-js/page-runtime';
import type { PageInbound } from '@iskorka/engine-js/page-runtime';

import { RUNNER_PORT_MESSAGE, RUNNER_WATCHDOG_FILE } from '../shared/runner.ts';

// The loop guard's watchdog starts with the document, while the page's thread
// is free: a worker cannot start once the tab code is stuck in a loop.
const watchdog = new Worker(`/${RUNNER_WATCHDOG_FILE}`, { type: 'module' });
const watchdogReady = new Promise<void>((resolve) => {
  watchdog.onmessage = () => resolve();
});

const moduleUrl = (code: string): string => URL.createObjectURL(new Blob([code], { type: 'text/javascript' }));

function receivePort(event: MessageEvent): void {
  const { type } = (event.data ?? {}) as { type?: unknown };
  const [port] = event.ports;
  if (window.parent === window || event.source !== window.parent || type !== RUNNER_PORT_MESSAGE || !port) return;
  window.removeEventListener('message', receivePort);
  startPageRuntime(
    {
      postMessage: (message) => port.postMessage(message),
      onMessage: (listener) => {
        port.onmessage = (incoming: MessageEvent<PageInbound>) => listener(incoming.data);
      },
    },
    {
      moduleUrl,
      watchLoops: (timeMs, buffer) => watchdogReady.then(() => watchdog.postMessage({ timeMs, buffer })),
      onUncaughtError: (listener) => {
        window.addEventListener('error', (error) => listener(error.error ?? error.message));
        window.addEventListener('unhandledrejection', (rejection) => listener(rejection.reason));
      },
      // Browser + Node: the page's main world has Node's require (no sandbox, no context isolation).
      useNode: ({ modules, workingDirectory, environment }) => {
        const nodeRequire = (globalThis as { require?: (id: string) => unknown }).require;
        if (!nodeRequire) throw new Error('this page has no Node');
        process.chdir(workingDirectory);
        Object.assign(process.env, environment);
        return nodeImportMap(modules, nodeRequire, moduleUrl);
      },
      // An import map added after the runtime's own module loaded still applies to the run's imports.
      mapImports: (imports) => {
        const map = document.createElement('script');
        map.type = 'importmap';
        map.textContent = JSON.stringify({ imports });
        document.head.append(map);
      },
    },
  );
}

window.addEventListener('message', receivePort);
