import { TraceMap, originalPositionFor } from '@jridgewell/trace-mapping';

import { instrument } from '../instrument/instrument.ts';
import { BrowserDepsError, bareImportsOf, bundleBrowserDeps, isNodeBuiltin, resolveForNode } from '../packages/browser-deps.ts';
import type { BrowserDepsOptions } from '../packages/browser-deps.ts';
import type { ImportSite, InstrumentResult } from '../instrument/instrument.ts';
import { LOOP_GUARD_GLOBAL, PROBE_RUNTIME_GLOBAL } from '../runtime/page-runtime.ts';
import type { NodeSetup, PageError, PageInbound, PageOutbound } from '../runtime/page-runtime.ts';
import type { RunRequest } from '../runtime/worker-messages.ts';
import { restoreTabText } from '../runtime/tab-text.ts';
import { ENTRY_FILENAME, serializeError, tabStack } from '../runtime/worker-messages.ts';
import type { SerializedError, WorkerMessage } from '../runtime/worker-messages.ts';
import type { RunExecution, RunExecutor } from './run-executor.ts';

// Browser environment: the host instruments the tab code and the tab's page
// executes it (runtime/page-runtime.ts). Each run gets a fresh document, so
// nothing carries over, and Stop is the page's reset: the code is interrupted
// and the document replaced, since timers outlive the interrupt.

export interface PageConnection {
  send: (message: PageInbound) => void;
  onMessage: (listener: (message: PageOutbound) => void) => void;
  close: () => void;
}

/** Where the run's packages come from and the URL the page loads a bundle from. */
export interface PagePackages extends BrowserDepsOptions {
  bundleUrl: (folder: string, file: string) => string;
}

/** The tab's page, as the host drives it: Electron's WebContentsView in the app, a worker thread in tests. */
export interface PageLink {
  /** Stops whatever runs in the page, loads a fresh document unless it is one already, and connects to its runtime. */
  freshPage: () => Promise<PageConnection>;
  /** Stops whatever runs in the page and leaves a fresh document. */
  reset: () => Promise<void>;
}

const SOURCE_MAP_COMMENT = /\/\/# sourceMappingURL=data:application\/json(?:;charset=[\w-]+)?;base64,([A-Za-z0-9+/=]+)\s*$/;
const RESOLVE_FAILURE = /module specifier "([^"]+)"/;

const escapeRegExp = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Places a page's error on the tab code: frames of the run's module through its source map, a failed import on its line. */
function placeError(error: PageError, instrumented: InstrumentResult, traceMap: () => TraceMap | undefined): SerializedError {
  const { name, message, stack, moduleUrl } = error;
  if (error.nonError) return { kind: 'runtime', name, message };
  let first: { line: number; column: number } | undefined;
  const frame = new RegExp(`${escapeRegExp(moduleUrl)}:(\\d+):(\\d+)`, 'g');
  // Frames of the module read like Node's source-mapped ones: __entry__.tsx:line:column.
  const mappedStack = stack?.replace(frame, (whole, line: string, column: string) => {
    const map = traceMap();
    const original = map ? originalPositionFor(map, { line: Number(line), column: Number(column) - 1 }) : undefined;
    if (!original || original.line === null || original.column === null) return whole;
    first ??= { line: original.line, column: original.column };
    return `${ENTRY_FILENAME}:${original.line}:${original.column + 1}`;
  });
  // The guard throws inside the loop body; the loop's own line is the useful one.
  if (error.loopLine !== undefined) return { kind: 'runtime', name, message, ...(mappedStack === undefined ? {} : { stack: tabStack(mappedStack) }), line: error.loopLine };
  const position = first ?? importLine(message, instrumented.imports);
  const restored = restoreTabText(message, position?.line, instrumented.probes);
  return {
    kind: 'runtime',
    name,
    message: restored,
    ...(mappedStack === undefined ? {} : { stack: tabStack(mappedStack.replace(message, restored)) }),
    ...position,
  };
}

// A module that cannot be resolved fails in the loader, with no frame of the tab code.
function importLine(message: string, imports: readonly ImportSite[]): { line: number } | undefined {
  const specifier = RESOLVE_FAILURE.exec(message)?.[1];
  const site = specifier === undefined ? undefined : imports.find((candidate) => candidate.specifier === specifier);
  return site ? { line: site.line } : undefined;
}

/** The bundles of a run's packages as an import map; nothing for a run without packages. */
async function importMapFor(code: string, packages: PagePackages | undefined): Promise<Record<string, string> | undefined> {
  const specifiers = bareImportsOf(code);
  if (specifiers.length === 0) return undefined;
  if (!packages) throw new BrowserDepsError(`Cannot find package '${specifiers[0]}'. Packages are not available here.`, specifiers[0] ?? '');
  const deps = await bundleBrowserDeps(specifiers, packages);
  return Object.fromEntries(Object.entries(deps.files).map(([specifier, file]) => [specifier, packages.bundleUrl(deps.folder, file)]));
}

/** Browser + Node: the run's imports go through the page's `require`, resolved as Node would in the tab. */
function nodeSetupFor(code: string, request: RunRequest, packages: PagePackages | undefined): NodeSetup {
  const lookup = { workingDirectory: request.workingDirectory, packageStoreDirectory: packages?.packageStoreDirectory ?? request.packageStoreDirectory };
  return {
    modules: bareImportsOf(code).map((specifier) => (isNodeBuiltin(specifier) ? { specifier } : { specifier, path: resolveForNode(specifier, lookup) })),
    workingDirectory: request.workingDirectory,
    ...(request.environment ? { environment: request.environment } : {}),
  };
}

export interface PageExecutorOptions {
  /** Browser + Node: the page has Node, packages load through `require` instead of bundles. */
  nodeAccess?: boolean;
}

export function createPageExecutor(link: PageLink, packages?: PagePackages, { nodeAccess = false }: PageExecutorOptions = {}): RunExecutor {
  return {
    environments: [nodeAccess ? 'browser-node' : 'browser'],
    start(request) {
      const messageListeners: Array<(message: WorkerMessage) => void> = [];
      const exitListeners: Array<() => void> = [];
      let connection: PageConnection | undefined;
      let terminated = false;
      let exited = false;

      const emit = (message: WorkerMessage): void => {
        if (exited) return;
        for (const listener of messageListeners) listener(message);
      };
      const exit = (): void => {
        if (exited) return;
        exited = true;
        connection?.close();
        for (const listener of exitListeners) listener();
      };

      const run = async (): Promise<void> => {
        let instrumented: InstrumentResult;
        try {
          instrumented = instrument(request.source, {
            filename: ENTRY_FILENAME,
            runtimeGlobal: PROBE_RUNTIME_GLOBAL,
            logpoints: request.logpoints,
            ...(request.loopGuard
              ? { loopGuard: { runtimeGlobal: LOOP_GUARD_GLOBAL, time: request.loopGuard.timeMs !== undefined, iterations: request.loopGuard.iterations } }
              : {}),
          });
        } catch (error) {
          // Nothing reached the page; the run is over at once, as a worker's would be.
          emit({ type: 'failed', error: serializeError(error) });
          emit({ type: 'idle', keepsValues: false });
          return;
        }
        const { probes, diagnostics } = instrumented;
        emit({ type: 'instrumented', probes, diagnostics });
        let importMap: Record<string, string> | undefined;
        let node: NodeSetup | undefined;
        try {
          if (nodeAccess) node = nodeSetupFor(instrumented.code, request, packages);
          else importMap = await importMapFor(instrumented.code, packages);
        } catch (error) {
          // A package the page cannot get fails the run on the line that imports it, before any page.
          const line = error instanceof BrowserDepsError ? instrumented.imports.find((site) => site.specifier === error.specifier)?.line : undefined;
          const reason = error instanceof Error ? error.message : String(error);
          const message = error instanceof BrowserDepsError ? reason : `Cannot prepare the packages for the page: ${reason}`;
          emit({ type: 'failed', error: { kind: 'runtime', name: 'Error', message, ...(line === undefined ? {} : { line }) } });
          emit({ type: 'idle', keepsValues: false });
          return;
        }
        if (terminated) return;
        let map: TraceMap | null | undefined;
        const traceMap = (): TraceMap | undefined => {
          if (map === undefined) {
            const encoded = SOURCE_MAP_COMMENT.exec(instrumented.code)?.[1];
            map = encoded ? new TraceMap(Buffer.from(encoded, 'base64').toString('utf8')) : null;
          }
          return map ?? undefined;
        };
        const page = await link.freshPage();
        if (terminated) {
          page.close();
          return;
        }
        connection = page;
        page.onMessage((message) => {
          if (message.type === 'failed') emit({ type: 'failed', error: placeError(message.error, instrumented, traceMap) });
          else emit(message);
        });
        page.send({
          type: 'start',
          code: instrumented.code,
          probes,
          ...(request.loopGuard ? { loopGuard: request.loopGuard } : {}),
          ...(importMap ? { importMap } : {}),
          ...(node ? { node } : {}),
        });
      };

      const crashListeners: Array<(error: unknown) => void> = [];
      // Listeners are attached right after start returns; the run begins after that.
      void Promise.resolve()
        .then(run)
        .catch((error: unknown) => {
          for (const listener of crashListeners) listener(error);
          exit();
        });

      const execution: RunExecution = {
        onMessage: (listener) => messageListeners.push(listener),
        onCrash: (listener) => crashListeners.push(listener),
        onExit: (listener) => exitListeners.push(listener),
        expand: (message) => {
          // Before the page has the run there are no values to open.
          if (connection) connection.send(message);
          else emit({ type: 'expanded', id: message.id });
        },
        // A page keeps nothing of the host alive.
        release: () => undefined,
        terminate: () => {
          if (terminated) return;
          terminated = true;
          // The run is over (and its values gone) once the page no longer runs its code.
          void link.reset().then(exit, (error: unknown) => {
            for (const listener of crashListeners) listener(error);
            exit();
          });
        },
      };
      return execution;
    },
  };
}
