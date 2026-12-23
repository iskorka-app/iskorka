import type { MessagePortMain } from 'electron';

import type { CompileResult, CompileTarget } from '@iskorka/engine-gleam/compiler';
import { COMPILER_GONE, createCompilerClient } from '@iskorka/engine-gleam/compiler-service';
import type { CompilerClient, CompilerPort } from '@iskorka/engine-gleam/compiler-service';

import type { CompilerRequest } from '../shared/engine-host-settings.ts';
import { electronCompilerPort } from './electron-compiler-port.ts';

// A Gleam tab host's connection to the app's one compiler. Main sends a port
// to a new compiler when one that worked dies, and a request the old one
// dropped as it died goes to the new one if it is there. A compiler that died
// before it worked is not started again by itself: the next compile asks for
// one, once.

export interface CompilerConnection {
  /** The port to the compiler, first or after the old one died; undefined when there is none to be had. */
  connect: (port: CompilerPort | undefined) => void;
  /** Null when a newer request of this tab replaced the request. */
  compile: (module: string, target: CompileTarget) => Promise<CompileResult | null>;
}

const GONE: CompileResult = { ok: false, error: COMPILER_GONE, warnings: [] };

/** `requestCompiler` asks for a new compiler, which comes, or does not, through `connect`. */
export function compilerConnection(requestCompiler: () => void): CompilerConnection {
  let compiler: CompilerClient | undefined;
  /** Compiles waiting for the compiler they asked for. */
  const waiting: Array<() => void> = [];

  const connected = (): Promise<void> => {
    if (compiler) return Promise.resolve();
    return new Promise((resolve) => {
      waiting.push(resolve);
      if (waiting.length === 1) requestCompiler();
    });
  };

  return {
    connect(port) {
      const client = port && createCompilerClient(port);
      compiler = client;
      port?.onClose(() => {
        if (compiler === client) compiler = undefined;
      });
      for (const resume of waiting.splice(0)) resume();
    },
    async compile(module, target) {
      await connected();
      const asked = compiler;
      if (!asked) return GONE;
      const result = await asked.compile(module, target);
      if (result && !result.ok && result.error === COMPILER_GONE && compiler && compiler !== asked) return compiler.compile(module, target);
      return result;
    },
  };
}

/** The connection of an engine host: main is asked over the host's own port. */
export const hostCompilerConnection = (): CompilerConnection =>
  compilerConnection(() => {
    const request: CompilerRequest = { type: 'compiler-request' };
    process.parentPort.postMessage(request);
  });

/** A port main sent, as the connection takes it. */
export const receivedCompilerPort = (port: MessagePortMain | undefined): CompilerPort | undefined => port && electronCompilerPort(port);
