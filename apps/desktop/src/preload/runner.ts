// Preload of the Browser environment's page. The page gets
// nothing of the app but the port to its engine host: the preload hands each
// port it receives into the page's own world. No contextBridge, no IPC.
import { ipcRenderer } from 'electron';

import { RUNNER_PORT_CHANNEL, RUNNER_PORT_MESSAGE } from '../shared/runner.ts';

ipcRenderer.on(RUNNER_PORT_CHANNEL, (event) => window.postMessage({ type: RUNNER_PORT_MESSAGE }, '*', event.ports));
