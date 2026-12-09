// A tab's page for the engine's tests: the page runtime in a
// worker thread. The run's module loads from a data: URL instead of a blob:
// one, a module hook stands in for the import map, and the loop watchdog runs
// in the test thread, which the code cannot block.
import { Buffer } from 'node:buffer';
import { createRequire, registerHooks } from 'node:module';
import { parentPort, workerData } from 'node:worker_threads';
import type { MessagePort } from 'node:worker_threads';

import { nodeImportMap } from '../../src/runtime/node-imports.ts';
import { startPageRuntime } from '../../src/runtime/page-runtime.ts';
import type { PageInbound } from '../../src/runtime/page-runtime.ts';

const { port } = workerData as { port: MessagePort };

startPageRuntime(
  { postMessage: (message) => port.postMessage(message), onMessage: (listener) => port.on('message', (message: PageInbound) => listener(message)) },
  {
    moduleUrl: (code) => `data:text/javascript;base64,${Buffer.from(code).toString('base64')}`,
    watchLoops: (timeMs, buffer) => parentPort?.postMessage({ type: 'watch', timeMs, buffer }),
    onUncaughtError: (listener) => {
      process.on('uncaughtException', listener);
      process.on('unhandledRejection', listener);
    },
    // Browser + Node: a worker thread cannot change its working folder; the E2E tests cover that part.
    useNode: ({ modules, environment }) => {
      Object.assign(process.env, environment);
      return nodeImportMap(modules, createRequire(import.meta.url), (code) => `data:text/javascript;base64,${Buffer.from(code).toString('base64')}`);
    },
    mapImports: (imports) => {
      registerHooks({
        resolve: (specifier, context, nextResolve) => {
          const url = imports[specifier];
          return url === undefined ? nextResolve(specifier, context) : { url, shortCircuit: true };
        },
      });
    },
  },
);
