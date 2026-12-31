import { MessageChannelMain, WebContentsView, net, session } from 'electron';
import type { BrowserWindow, MessagePortMain, WebContents } from 'electron';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import {
  RUNNER_DEPS_PATH,
  RUNNER_DROP_RUN_FUNCTION,
  RUNNER_FRAME_FILE,
  RUNNER_HOST_FILE,
  RUNNER_PAGE_URL,
  RUNNER_PORT_CHANNEL,
  RUNNER_RUN_URL,
  RUNNER_RUNTIME_FILE,
  RUNNER_SCHEME,
} from '../shared/runner.ts';
import type { ViewBounds } from '../shared/ipc.ts';

// Pages of the Browser environments. Each Browser
// draft gets a WebContentsView of its own: its own in-memory session, so its
// own renderer process, sandboxed, with nothing of the app but a port to its
// engine host (preload/runner.ts). A Browser + Node page has Node in its main
// world instead of the sandbox, still without a preload of the app's: main
// trusts IPC only from the app's own page, and navigation stays blocked.
//
// The page's top document loads once, before the view goes into the window:
// loading a top document gives the page the keyboard, and the editor must keep
// it while every keystroke runs the code. Each run gets a fresh iframe of the
// top document instead (runner/frame-host.ts), which takes no focus. Stop:
//   Runtime.terminateExecution through a debugger attached with no CDP
//   domains (without waiting: a page paused in DevTools never answers), then
//   the top document drops the run's frame; if it does not answer in time, the
//   renderer is crashed and the top document loaded again, out of the window.
//
// `top.close()` does nothing (runner/frame-host.ts), but code can still close
// the page with another window's `close`, and main cannot refuse that. The
// next run, or Stop, then gets a new page in its place.

/** After Runtime.terminateExecution the top document answers within milliseconds; one still running code does not answer at all. */
const RESET_TIMEOUT_MS = 1000;
/** A load with no code to stop: the first one starts the renderer, which a slow CI machine takes a while for. */
const LOAD_TIMEOUT_MS = 10_000;
const CRASH_TIMEOUT_MS = 2000;

const TOP_HTML = `<!doctype html>
<html>
  <head>
    <meta charset="utf-8" />
    <title>Draft</title>
    <style>
      html, body { margin: 0; height: 100%; overflow: hidden; background: #fff; }
      iframe { display: block; width: 100%; height: 100%; border: 0; }
    </style>
    <script type="module" src="/${RUNNER_HOST_FILE}"></script>
  </head>
  <body></body>
</html>
`;

const RUN_HTML = `<!doctype html>
<html>
  <head>
    <meta charset="utf-8" />
    <title>Draft</title>
    <script type="module" src="/${RUNNER_RUNTIME_FILE}"></script>
  </head>
  <body>
    <div id="root"></div>
  </body>
</html>
`;

// Cross-origin isolation gives the page SharedArrayBuffer, which the loop
// guard's watchdog needs; `credentialless` still loads images and other
// no-cors resources from anywhere, only without cookies. The tab code is the
// user's own: it may load scripts from the web, eval, and fetch anything.
const PAGE_HEADERS = {
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Embedder-Policy': 'credentialless',
  'Content-Security-Policy': [
    "default-src 'self' blob: data: https:",
    "script-src 'self' blob: https: 'unsafe-eval' 'unsafe-inline'",
    "style-src 'self' blob: data: https: 'unsafe-inline'",
    "img-src * blob: data:",
    "media-src * blob: data:",
    "font-src * data:",
    'connect-src *',
    "worker-src 'self' blob:",
  ].join('; '),
};

export interface RunnerPage {
  /** Shows the page over this part of the window (the web view panel), or hides it with null. */
  place: (window: BrowserWindow, bounds: ViewBounds | null) => void;
  /** Stops whatever runs in the page and loads a fresh document unless it is one already. */
  reset: () => Promise<void>;
  /** A fresh document connected to the engine host through the returned port. */
  freshPage: () => Promise<MessagePortMain>;
  destroy: () => void;
}

interface RunnerFiles {
  /** The page's own built files (out/runner). */
  filesDirectory: string;
  /** Bundles of the draft's packages, under RUNNER_DEPS_PATH. */
  depsDirectory: string;
}

const servedSessions = new WeakSet<Electron.Session>();

/** A file under `directory` for a URL path inside it; undefined for anything that would leave it. */
function fileWithin(directory: string, urlPath: string): string | undefined {
  const filePath = path.normalize(path.join(directory, decodeURIComponent(urlPath)));
  return filePath.startsWith(directory + path.sep) ? filePath : undefined;
}

function serveRunnerFiles(target: Electron.Session, { filesDirectory, depsDirectory }: RunnerFiles): void {
  if (servedSessions.has(target)) return;
  servedSessions.add(target);
  target.protocol.handle(RUNNER_SCHEME, async (request) => {
    const url = new URL(request.url);
    const html = url.pathname === `/${RUNNER_FRAME_FILE}` ? RUN_HTML : url.pathname === '/' || url.pathname === '/index.html' ? TOP_HTML : undefined;
    if (html !== undefined) return new Response(html, { headers: { 'Content-Type': 'text/html; charset=utf-8', ...PAGE_HEADERS } });
    const filePath = url.pathname.startsWith(RUNNER_DEPS_PATH)
      ? fileWithin(depsDirectory, url.pathname.slice(RUNNER_DEPS_PATH.length))
      : fileWithin(filesDirectory, url.pathname);
    if (!filePath) return new Response('Not found', { status: 404 });
    const response = await net.fetch(pathToFileURL(filePath).href);
    const headers = new Headers(response.headers);
    for (const [name, value] of Object.entries(PAGE_HEADERS)) headers.set(name, value);
    return new Response(response.body, { status: response.status, headers });
  });
}

const sleep = (ms: number): Promise<false> => new Promise((resolve) => setTimeout(() => resolve(false), ms));

/** True once the top document has loaded; false when it did not load in time or the load failed. */
function loadWithin(contents: WebContents, ms: number): Promise<boolean> {
  const loaded = contents.loadURL(RUNNER_PAGE_URL).then(
    () => true,
    () => false,
  );
  return Promise.race([loaded, sleep(ms)]);
}

/**
 * Creates the page of one Browser draft. `key` names its in-memory session,
 * unique per page, so a page never shares a renderer process with another.
 */
export function createRunnerPage(key: string, options: RunnerFiles & { preloadPath: string; nodeIntegration: boolean }): RunnerPage {
  const partition = `runner-${key}`;
  serveRunnerFiles(session.fromPartition(partition), options);
  let canTerminate = false;

  const createView = (): WebContentsView => {
    const created = new WebContentsView({
      webPreferences: {
        partition,
        preload: options.preloadPath,
        sandbox: !options.nodeIntegration,
        contextIsolation: !options.nodeIntegration,
        nodeIntegration: options.nodeIntegration,
        // The page runs while it is not shown; its timers must keep their pace.
        backgroundThrottling: false,
      },
    });
    const own = created.webContents;
    canTerminate = false;
    try {
      own.debugger.attach('1.3');
      canTerminate = true;
    } catch (error) {
      console.warn('the Browser page has no debugger; Stop will crash its renderer instead', error);
    }
    own.debugger.on('detach', (_event, reason) => {
      // A page that closed itself has nothing left to stop, and may have been replaced by now.
      if (own !== contents || own.isDestroyed()) return;
      canTerminate = false;
      console.warn(`the Browser page's debugger detached (${reason}); Stop will crash its renderer instead`);
    });
    // The run's frame stays on the run document; the top document is held by lockDownWebContents.
    own.on('will-frame-navigate', (event) => {
      if (event.frame?.parent === own.mainFrame && event.url !== RUNNER_RUN_URL) event.preventDefault();
    });
    return created;
  };
  let view = createView();
  let contents = view.webContents;

  let destroyed = false;
  let shownIn: BrowserWindow | undefined;
  /** Where the panel wants the page; it goes there once the top document has loaded. */
  let wanted: { window: BrowserWindow; bounds: ViewBounds } | undefined;
  let topReady = false;

  const show = (): void => {
    // A page the code closed cannot go into a window; the next run's page goes where the panel wants it by then.
    if (destroyed || contents.isDestroyed() || !topReady || !wanted || wanted.window.isDestroyed()) return;
    const { window, bounds } = wanted;
    if (shownIn !== window) {
      hide();
      window.contentView.addChildView(view);
      shownIn = window;
    }
    view.setBounds({ x: Math.round(bounds.x), y: Math.round(bounds.y), width: Math.round(bounds.width), height: Math.round(bounds.height) });
  };
  // As the window closes, its own web contents go before it does, and the
  // page's before or after them (it depends on the system); a page may also
  // have closed itself. Asking either for the keyboard would then throw.
  const hide = (): void => {
    if (shownIn && !shownIn.isDestroyed()) {
      const hadKeyboard = !contents.isDestroyed() && contents.isFocused();
      shownIn.contentView.removeChildView(view);
      // Otherwise nothing has the keyboard once the page is gone (another tab shown by a shortcut, say).
      if (hadKeyboard && !shownIn.webContents.isDestroyed()) shownIn.webContents.focus();
    }
    shownIn = undefined;
  };

  /** Loads the top document out of the window, so the load takes no focus, then shows the page where the panel wants it. */
  const loadTop = async (): Promise<boolean> => {
    topReady = false;
    hide();
    const loaded = await loadWithin(contents, LOAD_TIMEOUT_MS);
    topReady = loaded;
    show();
    return loaded;
  };
  let topLoaded = loadTop();

  /** No run's frame in the page, so no code of a run. */
  let fresh = true;
  /** A port went to the current run's frame, so code may run in it. */
  let codeMayRun = false;
  // Resets and port hand-outs run one at a time, in the order asked.
  let queue: Promise<unknown> = Promise.resolve();
  const inOrder = <T>(step: () => Promise<T>): Promise<T> => {
    const next = queue.then(step);
    queue = next.catch(() => undefined);
    return next;
  };

  const crashRenderer = async (): Promise<void> => {
    const gone = new Promise<true>((resolve) => contents.once('render-process-gone', () => resolve(true)));
    contents.forcefullyCrashRenderer();
    await Promise.race([gone, sleep(CRASH_TIMEOUT_MS)]);
  };

  /** After the code closed the page: a new one, in the same session, so what the code stored stays. */
  const replacePage = (): void => {
    hide();
    view = createView();
    contents = view.webContents;
    codeMayRun = false;
    fresh = true;
    topLoaded = loadTop();
  };

  /** The way out when the page does not answer: a new renderer and the top document again. */
  const restartPage = async (): Promise<void> => {
    // It may have closed itself while it was asked to drop the run.
    if (contents.isDestroyed()) {
      replacePage();
    } else {
      await crashRenderer();
      topLoaded = loadTop();
    }
    if (!(await topLoaded)) throw new Error('the Browser page did not load after a crash');
  };

  /** The top document drops the run's frame; false if it did not answer in time (its thread is stuck). */
  const dropRun = (): Promise<boolean> =>
    Promise.race([
      contents.executeJavaScript(`globalThis.${RUNNER_DROP_RUN_FUNCTION}?.()`).then(
        () => true,
        () => false,
      ),
      sleep(RESET_TIMEOUT_MS),
    ]);

  const resetNow = async (): Promise<void> => {
    if (destroyed) throw new Error('the Browser page is gone');
    if (contents.isDestroyed()) replacePage();
    if (!(await topLoaded)) await restartPage();
    if (fresh) return;
    if (codeMayRun && canTerminate) {
      // Not awaited: a page paused in DevTools never answers.
      contents.debugger.sendCommand('Runtime.terminateExecution').catch((error: unknown) => {
        if (!destroyed) console.warn('Runtime.terminateExecution failed', error);
      });
    }
    if (!(codeMayRun && !canTerminate) && (await dropRun())) {
      codeMayRun = false;
      fresh = true;
      return;
    }
    await restartPage();
    codeMayRun = false;
    fresh = true;
  };

  return {
    place(window, bounds) {
      if (destroyed) return;
      wanted = bounds ? { window, bounds } : undefined;
      if (wanted) show();
      else hide();
    },
    reset: () => inOrder(resetNow),
    freshPage: () =>
      inOrder(async () => {
        await resetNow();
        fresh = false;
        codeMayRun = true;
        const { port1, port2 } = new MessageChannelMain();
        contents.postMessage(RUNNER_PORT_CHANNEL, null, [port2]);
        return port1;
      }),
    destroy: () => {
      if (destroyed) return;
      destroyed = true;
      hide();
      if (contents.isDestroyed()) return;
      if (contents.debugger.isAttached()) contents.debugger.detach();
      contents.close();
    },
  };
}
