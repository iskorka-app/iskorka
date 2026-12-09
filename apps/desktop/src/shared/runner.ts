// The Browser environment's page: what main, the page's
// preload and the page runtime agree on. The page is served on its own scheme
// from its own in-memory session (main/runner-pages.ts).

export const RUNNER_SCHEME = 'runner';
export const RUNNER_PAGE_URL = `${RUNNER_SCHEME}://tab/index.html`;
/** Main → the page's preload: the MessagePort to the engine host, once per document. */
export const RUNNER_PORT_CHANNEL = 'runner:port';
/** The preload → the page: the same port, posted into the page's own world. */
export const RUNNER_PORT_MESSAGE = 'iskorka:runner-port';
/** Path on the page's origin the bundles of its packages are served under. */
export const RUNNER_DEPS_PATH = '/deps/';
/** Built files of the page next to the main build: out/runner/<name>. */
export const RUNNER_RUNTIME_FILE = 'runtime.js';
export const RUNNER_WATCHDOG_FILE = 'watchdog.js';
/** The page's top document keeps the run's frame (runner/frame-host.ts). */
export const RUNNER_HOST_FILE = 'host.js';
/** The document of one run, in an iframe of the top document. */
export const RUNNER_FRAME_FILE = 'run.html';
export const RUNNER_RUN_URL = `${RUNNER_SCHEME}://tab/${RUNNER_FRAME_FILE}`;
/** Main calls this in the top document to drop the run's frame (Stop, or before the next run). */
export const RUNNER_DROP_RUN_FUNCTION = '__iskorkaDropRun';
