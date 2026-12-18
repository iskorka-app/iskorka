import { registerHooks } from 'node:module';
import type { LoadFnOutput, ResolveFnOutput } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parentPort } from 'node:worker_threads';

import type { ConsoleLevel } from '@iskorka/engine-protocol';
import { createProbeRuntime } from '@iskorka/engine-js/probes';
import { ValueRegistry } from '@iskorka/engine-js/serialize';
import type { HostMessage, SerializedError, StartRunMessage, WorkerMessage } from '@iskorka/engine-js/worker-messages';

import { TAB_MODULE, isGleamRunRequest } from './run-plan.ts';
import type { GleamRunPlan } from './run-plan.ts';
import { GleamValues, loadGleamClasses } from './values.ts';

// The worker of a Gleam tab's run, speaking the JS run
// worker's messages (engine-js runtime/worker-messages.ts) so the JS engine
// host serves it as it is. The compiled module is served from memory as a
// file of the vendored stdlib's folder, where its `./gleam/*.mjs` imports
// lie; its probe module, `./iskorka_probe.mjs`, from memory too. Installed
// packages run from the native gleam's build, but on the vendored stdlib and
// prelude: one copy of each, or `instanceof` fails across them.

/** The probe module's file name, as script-mode.ts declares it. */
const PROBE_MODULE_FILE = 'iskorka_probe.mjs';
const ENTRY_FILE = '__iskorka_tab__.mjs';
const PROBE_MODULE_CODE = 'export const at = (id) => globalThis.__iskorkaGleam.at(id);\n';

/** What a Gleam error says it is (prelude.mjs makeError), as the error's name. */
const GLEAM_ERROR_NAMES: Readonly<Record<string, string>> = { panic: 'panic', todo: 'todo', let_assert: 'let assert', assert: 'assert' };

interface GleamRuntime {
  /** Called as a top-level statement starts (or a probed one inside); its function gets the value. */
  at: (probeId: number) => (value: unknown) => unknown;
  /** Stands in for the compiled module's `echo`: the value itself, on the echo's line. */
  echo: (value: unknown, message: unknown, moduleLine: number) => unknown;
}

declare global {
  // Read by the probe module and by the compiled module's `echo`.
  var __iskorkaGleam: GleamRuntime | undefined;
}

const CONSOLE_LEVELS: readonly ConsoleLevel[] = ['log', 'info', 'warn', 'error', 'debug'];

/** Objects behind this run's handles; a worker serves one run. The JS serializer's take FFI values. */
const jsRegistry = new ValueRegistry();
/** The run's values in Gleam's terms, once the run has loaded Gleam's classes. */
let values: GleamValues | undefined;

/** gleam/string's inspect: a value as Gleam writes it, for the text of an error. */
type Inspect = (value: unknown) => string;

/** What a failed `let assert` or `assert` had in hand (prelude.mjs makeError), in Gleam's words. */
function failedValues(error: Error, inspect: Inspect): string {
  const kind = Reflect.get(error, 'gleam_error');
  if (kind === 'let_assert') return `\nValue: ${inspect(Reflect.get(error, 'value'))}`;
  if (kind !== 'assert') return '';
  // A comparison keeps both sides; another assert only the expression it checked.
  const sides = ['left', 'right'].flatMap((side) => {
    const operand: unknown = Reflect.get(error, side);
    return typeof operand === 'object' && operand !== null && 'value' in operand ? [`${side === 'left' ? 'Left' : 'Right'}: ${inspect(operand.value)}`] : [];
  });
  return sides.length > 0 ? `\n${sides.join('\n')}` : '';
}

function serializeGleamError(error: unknown, plan: GleamRunPlan, currentLine: number | undefined, inspect: Inspect): SerializedError {
  if (!(error instanceof Error)) return { kind: 'runtime', name: 'Error', message: String(error), ...(currentLine ? { line: currentLine } : {}) };
  const kind = Reflect.get(error, 'gleam_error');
  const moduleLine = Reflect.get(error, 'line');
  // A Gleam error knows its line in the module; any other error belongs to the statement that ran.
  const gleamLine = Reflect.get(error, 'module') === TAB_MODULE && typeof moduleLine === 'number' ? plan.sourceLines[moduleLine - 1] : undefined;
  const line = gleamLine ?? currentLine;
  const name = typeof kind === 'string' ? (GLEAM_ERROR_NAMES[kind] ?? kind) : error.name;
  return { kind: 'runtime', name, message: error.message + failedValues(error, inspect), ...(line ? { line } : {}) };
}

/** `file`'s path below `root`, split; undefined when it is not below. */
function below(root: string, file: string): string[] | undefined {
  const relative = path.relative(root, file);
  return relative === '' || relative.startsWith('..') || path.isAbsolute(relative) ? undefined : relative.split(path.sep);
}

/**
 * Where a module the tab or a package imports lies. The compiler writes the
 * tab's imports of a package as the native build lays it out
 * (`../gleam_json/gleam/json.mjs`), from the vendored stdlib's folder; the
 * build's own stdlib and prelude give way to the vendored ones.
 */
function packageModule(file: string, plan: GleamRunPlan): string | undefined {
  if (plan.packagesDirectory === undefined) return undefined;
  const vendorRoot = path.dirname(plan.libraryDirectory);
  const prelude = path.join(vendorRoot, 'prelude.mjs');
  const inBuild = below(plan.packagesDirectory, file);
  if (inBuild) {
    if (inBuild.length === 1 && inBuild[0] === 'prelude.mjs') return prelude;
    if (inBuild[0] === 'gleam_stdlib') return path.join(plan.libraryDirectory, ...inBuild.slice(1));
    return file;
  }
  const inVendor = below(vendorRoot, file);
  const library = path.basename(plan.libraryDirectory);
  if (inVendor && inVendor.length > 1 && inVendor[0] !== library) return path.join(plan.packagesDirectory, ...inVendor);
  return undefined;
}

function serveModules(entryUrl: string, probeUrl: string, plan: GleamRunPlan): void {
  registerHooks({
    resolve(specifier, context, nextResolve): ResolveFnOutput {
      if (specifier === entryUrl) return { url: entryUrl, format: 'module', shortCircuit: true };
      if (context.parentURL === entryUrl && specifier === `./${PROBE_MODULE_FILE}`) return { url: probeUrl, format: 'module', shortCircuit: true };
      if (specifier.startsWith('.') && context.parentURL?.startsWith('file:')) {
        const module = packageModule(path.resolve(path.dirname(fileURLToPath(context.parentURL)), specifier), plan);
        if (module !== undefined) return { url: pathToFileURL(module).href, format: 'module', shortCircuit: true };
      }
      return nextResolve(specifier, context);
    },
    load(url, context, nextLoad): LoadFnOutput {
      if (url === entryUrl) return { format: 'module', source: plan.code, shortCircuit: true };
      if (url === probeUrl) return { format: 'module', source: PROBE_MODULE_CODE, shortCircuit: true };
      return nextLoad(url, context);
    },
  });
}

async function run({ request }: StartRunMessage, post: (message: WorkerMessage) => void): Promise<void> {
  if (!isGleamRunRequest(request)) throw new Error('a Gleam run worker got a run without its plan');
  const plan = request.gleam;
  const gleamValues = new GleamValues(await loadGleamClasses(plan.libraryDirectory), jsRegistry);
  const gleamString: { inspect: Inspect } = await import(pathToFileURL(path.join(plan.libraryDirectory, 'gleam', 'string.mjs')).href);
  values = gleamValues;
  const runtime = createProbeRuntime(
    (records, dropped) =>
      post({
        type: 'records',
        records,
        ...(dropped ? { dropped: [...dropped].map(([probeId, count]) => ({ probeId, count })) } : {}),
      }),
    jsRegistry,
    (value) => gleamValues.serialize(value),
  );
  const statements = new Map(plan.statements.map((statement) => [statement.probeId, statement]));
  const shown = new Set(plan.shownProbes);
  const echoes = new Map(plan.echoes.map(({ moduleLine, probeId }) => [moduleLine, probeId]));
  /** The top-level statement running: output and errors without a line of their own are its. */
  let current: { outputProbeId: number; line: number } | undefined;

  // Output while no statement runs (module code, a tab with its own main) stays lineless.
  runtime.captureLibraryConsole();
  const lineless = new Map(CONSOLE_LEVELS.map((level) => [level, console[level]] as const));
  const output = (level: ConsoleLevel, args: unknown[]): void => {
    if (current) runtime.probeConsole(current.outputProbeId, level, ...args);
    else lineless.get(level)?.(...args);
  };
  for (const level of CONSOLE_LEVELS) console[level] = (...args: unknown[]) => output(level, args);
  const write = (level: ConsoleLevel): typeof process.stdout.write =>
    ((chunk: string | Uint8Array, encodingOrCallback?: BufferEncoding | ((error?: Error | null) => void), callback?: (error?: Error | null) => void): boolean => {
      const encoding = typeof encodingOrCallback === 'string' ? encodingOrCallback : 'utf8';
      const text = typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString(encoding);
      // io.println ends with the newline a terminal needs; the entry is the text itself.
      output(level, [text.endsWith('\n') ? text.slice(0, -1) : text]);
      (typeof encodingOrCallback === 'function' ? encodingOrCallback : callback)?.();
      return true;
    }) as typeof process.stdout.write;
  process.stdout.write = write('log');
  process.stderr.write = write('error');

  globalThis.__iskorkaGleam = {
    at(probeId) {
      const statement = statements.get(probeId);
      if (statement) current = statement;
      return (value) => {
        if (shown.has(probeId)) runtime.probe(probeId, value);
        return value;
      };
    },
    // The value itself after the echo's message, as Elixir's IO.inspect shows its label.
    echo(value, message, moduleLine) {
      const probeId = echoes.get(moduleLine) ?? (current ? current.outputProbeId : undefined);
      const label = typeof message === 'string' ? message : undefined;
      if (probeId === undefined) output('log', label === undefined ? [value] : [label, value]);
      else runtime.probeInspect(probeId, label, value);
      return value;
    },
  };

  if (request.environment) Object.assign(process.env, request.environment);
  process.once('beforeExit', () => {
    runtime.flush();
    const keepsValues = gleamValues.size > 0;
    post({ type: 'idle', keepsValues });
    if (keepsValues) port.ref();
  });
  process.on('uncaughtExceptionMonitor', () => runtime.flush());

  const entryUrl = pathToFileURL(path.join(plan.libraryDirectory, ENTRY_FILE)).href;
  serveModules(entryUrl, pathToFileURL(path.join(plan.libraryDirectory, PROBE_MODULE_FILE)).href, plan);
  try {
    const module: { main?: () => unknown } = await import(entryUrl);
    const result = module.main?.();
    runtime.flush();
    post({ type: 'evaluated', result: gleamValues.serialize(result) });
  } catch (error) {
    runtime.flush();
    post({ type: 'failed', error: serializeGleamError(error, plan, current?.line, gleamString.inspect) });
  }
}

if (parentPort === null) {
  throw new Error('the Gleam run worker must be started as a worker thread');
}
const port = parentPort;
const post = (outgoing: WorkerMessage): void => port.postMessage(outgoing);
port.on('message', (message: HostMessage) => {
  if (message.type === 'start') {
    port.unref();
    void run(message, post);
    return;
  }
  const expansion = values?.expand(message.handle, message.offset, message.limit);
  post({ type: 'expanded', id: message.id, ...(expansion ? { expansion } : {}) });
});
