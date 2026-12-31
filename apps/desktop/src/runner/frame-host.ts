// The top document of a Browser draft's page. It loads once, while the
// page is not yet in the window, and stays: each run gets a fresh iframe of
// its own instead of a fresh top document, because loading a top document
// takes the keyboard from the editor, and every keystroke runs the code. The
// frame is the run's document: its globals, timers and listeners go with it.
import { RUNNER_DROP_RUN_FUNCTION, RUNNER_FRAME_FILE, RUNNER_PORT_MESSAGE } from '../shared/runner.ts';

declare global {
  var __iskorkaDropRun: (() => void) | undefined;
}

let frame: HTMLIFrameElement | undefined;

function dropRun(): void {
  frame?.remove();
  frame = undefined;
}

/** Browser + Node: nodeIntegration reaches only the top document, so the run's frame gets its Node. */
function shareNode(target: Window): void {
  const top = globalThis as unknown as Record<string, unknown>;
  if (typeof top.require !== 'function') return;
  Object.assign(target, { require: top.require, process: top.process, Buffer: top.Buffer, module: top.module, global: target });
}

globalThis[RUNNER_DROP_RUN_FUNCTION] = dropRun;

// A browser ignores `close()` on a page no script opened, and so does this one.
// Electron would close the page and, in Browser + Node, the app's own window.
window.close = () => undefined;

// The preload posts the port to the engine host once per run; it goes into a fresh frame.
window.addEventListener('message', (event) => {
  const { type } = (event.data ?? {}) as { type?: unknown };
  const [port] = event.ports;
  if (event.source !== window || type !== RUNNER_PORT_MESSAGE || !port) return;
  dropRun();
  const next = document.createElement('iframe');
  next.title = 'Draft';
  next.src = `/${RUNNER_FRAME_FILE}`;
  // `load` comes after the frame's runtime module ran, so its listener is there.
  next.addEventListener(
    'load',
    () => {
      const target = next.contentWindow;
      if (!target || frame !== next) return;
      shareNode(target);
      target.postMessage({ type: RUNNER_PORT_MESSAGE }, window.location.origin, [port]);
    },
    { once: true },
  );
  frame = next;
  document.body.append(next);
});
