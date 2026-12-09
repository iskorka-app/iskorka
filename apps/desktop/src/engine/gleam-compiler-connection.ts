import type { MessagePortMain } from 'electron';

import type { CompileResult, CompileTarget } from '@iskorka/engine-gleam/compiler';
import { COMPILER_GONE, createCompilerClient } from '@iskorka/engine-gleam/compiler-service';
import type { CompilerClient } from '@iskorka/engine-gleam/compiler-service';

import { electronCompilerPort } from './electron-compiler-port.ts';

// A Gleam tab host's connection to the app's one compiler: main sends a port
// to a new compiler when the old one dies, and a request the old one dropped
// as it died goes to the new one if it is there.

export interface CompilerConnection {
  /** The port to the compiler, first or after the old one died. */
  connect: (port: MessagePortMain) => void;
  /** Null when a newer request of this tab replaced the request. */
  compile: (module: string, target: CompileTarget) => Promise<CompileResult | null>;
}

const GONE: CompileResult = { ok: false, error: COMPILER_GONE, warnings: [] };

export function compilerConnection(): CompilerConnection {
  let compiler: CompilerClient | undefined;
  return {
    connect(port) {
      compiler = createCompilerClient(electronCompilerPort(port));
    },
    async compile(module, target) {
      const asked = compiler;
      if (!asked) return GONE;
      const result = await asked.compile(module, target);
      if (result && !result.ok && result.error === COMPILER_GONE && compiler !== asked) return compiler ? compiler.compile(module, target) : result;
      return result;
    },
  };
}
