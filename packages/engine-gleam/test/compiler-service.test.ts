import { MessageChannel } from 'node:worker_threads';
import type { MessagePort } from 'node:worker_threads';
import { afterEach, describe, expect, it } from 'vitest';

import type { CompileResult } from '../src/compiler.ts';
import { COMPILER_GONE, createCompilerClient, createCompilerService } from '../src/compiler-service.ts';
import type { CompilerPort, CompilerService } from '../src/compiler-service.ts';

const ports: MessagePort[] = [];

afterEach(() => {
  for (const port of ports.splice(0)) port.close();
});

const nodePort = (port: MessagePort): CompilerPort => ({
  send: (message) => port.postMessage(message),
  onMessage: (handler) => port.on('message', handler),
  onClose: (handler) => port.on('close', handler),
});

/** A client wired to the service through a real MessageChannel, as an engine host would be. */
function connectClient(service: CompilerService) {
  const { port1, port2 } = new MessageChannel();
  ports.push(port1, port2);
  service.connect(nodePort(port1));
  return { client: createCompilerClient(nodePort(port2)), close: () => port2.close() };
}

const echoCompile = (compiled: string[]) => (source: string): CompileResult => {
  compiled.push(source);
  return source.includes('bad') ? { ok: false, error: `error in ${source}`, warnings: [] } : { ok: true, code: `code of ${source}`, warnings: [] };
};

describe('Gleam compiler service', () => {
  it('should answer each request with its result', async () => {
    const service = createCompilerService(echoCompile([]));
    const { client } = connectClient(service);
    await expect(client.compile('a')).resolves.toEqual({ ok: true, code: 'code of a', warnings: [] });
  });

  it('should compile only the latest of the requests a tab sends before the first was taken', async () => {
    const compiled: string[] = [];
    const service = createCompilerService(echoCompile(compiled));
    const { client } = connectClient(service);
    const results = await Promise.all([client.compile('first'), client.compile('second'), client.compile('third')]);
    expect(results.map((result) => (result?.ok ? result.code : result))).toEqual([null, null, 'code of third']);
    expect(compiled).toEqual(['third']);
  });

  it("should keep one tab's error away from another tab's result", async () => {
    const service = createCompilerService(echoCompile([]));
    const failing = connectClient(service);
    const working = connectClient(service);
    const [bad, good] = await Promise.all([failing.client.compile('bad'), working.client.compile('good')]);
    expect(bad).toEqual({ ok: false, error: 'error in bad', warnings: [] });
    expect(good).toEqual({ ok: true, code: 'code of good', warnings: [] });
  });

  it('should count its clients, so the app can stop it at none', async () => {
    const service = createCompilerService(echoCompile([]));
    const first = connectClient(service);
    connectClient(service);
    expect(service.clients).toBe(2);
    first.close();
    await expect.poll(() => service.clients).toBe(1);
  });

  it('should answer a request with an error when the compiler goes away before answering', async () => {
    const { port1, port2 } = new MessageChannel();
    ports.push(port1, port2);
    const client = createCompilerClient(nodePort(port2));
    const result = client.compile('a');
    port1.close();
    await expect(result).resolves.toEqual({ ok: false, error: COMPILER_GONE, warnings: [] });
  });
});
