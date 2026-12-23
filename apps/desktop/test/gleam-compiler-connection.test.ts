import { describe, expect, it } from 'vitest';

import { COMPILER_GONE } from '@iskorka/engine-gleam/compiler-service';
import type { CompilerPort } from '@iskorka/engine-gleam/compiler-service';

import { compilerConnection } from '../src/engine/gleam-compiler-connection.ts';

interface FakeCompiler {
  port: CompilerPort;
  die: () => void;
}

/** A compiler's port: one that works answers with the source, one that does not stays silent until it dies. */
function fakeCompiler(works = true): FakeCompiler {
  const messageHandlers: Array<(message: unknown) => void> = [];
  const closeHandlers: Array<() => void> = [];
  return {
    port: {
      send: (message) => {
        if (!works || message.type !== 'compile') return;
        const reply = { type: 'compiled', id: message.id, result: { ok: true, code: message.source, warnings: [] } };
        queueMicrotask(() => messageHandlers.forEach((handler) => handler(reply)));
      },
      onMessage: (handler) => messageHandlers.push(handler),
      onClose: (handler) => closeHandlers.push(handler),
    },
    die: () => closeHandlers.forEach((handler) => handler()),
  };
}

const compiled = (code: string) => ({ ok: true, code, warnings: [] });
const GONE = { ok: false, error: COMPILER_GONE, warnings: [] };

describe('compilerConnection', () => {
  it('should ask for one compiler when two runs find none, and serve both with it', async () => {
    let requests = 0;
    const connection = compilerConnection(() => {
      requests += 1;
    });
    const first = fakeCompiler();
    connection.connect(first.port);
    first.die();
    const runs = [connection.compile('a', 'javascript'), connection.compile('b', 'javascript')];
    expect(requests).toBe(1);
    connection.connect(fakeCompiler().port);
    await expect(Promise.all(runs)).resolves.toEqual([compiled('a'), compiled('b')]);
  });

  it('should ask once per compile for a compiler that keeps dying', async () => {
    let requests = 0;
    const connection = compilerConnection(() => {
      requests += 1;
      const compiler = fakeCompiler(false);
      queueMicrotask(() => {
        connection.connect(compiler.port);
        setTimeout(compiler.die);
      });
    });
    await expect(connection.compile('a', 'javascript')).resolves.toEqual(GONE);
    expect(requests).toBe(1);
    await expect(connection.compile('a', 'javascript')).resolves.toEqual(GONE);
    expect(requests).toBe(2);
  });

  it('should answer that the compiler is gone when none could be started', async () => {
    const connection = compilerConnection(() => connection.connect(undefined));
    await expect(connection.compile('a', 'javascript')).resolves.toEqual(GONE);
  });

  it('should give a request the dead compiler dropped to the one that replaced it', async () => {
    const connection = compilerConnection(() => undefined);
    const dying = fakeCompiler(false);
    connection.connect(dying.port);
    const run = connection.compile('a', 'javascript');
    await Promise.resolve();
    connection.connect(fakeCompiler().port);
    dying.die();
    await expect(run).resolves.toEqual(compiled('a'));
  });
});
