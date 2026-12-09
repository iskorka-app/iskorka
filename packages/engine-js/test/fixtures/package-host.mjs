// Utility process for the package host smoke test: answers a list of requests
// with Electron's own Node, as the app's installer process will.
import { createPackageHost } from '../../src/packages/package-host.ts';

process.parentPort.once('message', async ({ data: { settings, requests } }) => {
  const host = createPackageHost(settings);
  const replies = await Promise.all(requests.map(host.handle));
  process.parentPort.postMessage({ node: process.versions.node, electron: process.versions.electron, replies });
});
