// Utility process host for the smoke test: one worker thread per run, as the
// per-tab engine host does. It collects the worker's messages until the
// worker exits on its own.
import { Worker } from 'node:worker_threads';

const runWorkerUrl = new URL('../../src/runtime/run-worker.ts', import.meta.url);

process.parentPort.once('message', ({ data: request }) => {
  const worker = new Worker(runWorkerUrl);
  worker.postMessage({ type: 'start', request });
  const report = { status: 'ok', hostCwd: process.cwd(), hostNode: process.versions.node };
  worker.on('message', (message) => {
    if (message.type === 'evaluated') report.result = message.result;
    if (message.type === 'failed') Object.assign(report, { status: 'error', ...message.error });
  });
  worker.on('error', (error) => Object.assign(report, { status: 'error', name: error.name, message: error.message }));
  worker.on('exit', () => process.parentPort.postMessage(report));
});
