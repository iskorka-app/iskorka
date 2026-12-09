import { cpSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { loadGleamCompiler } from '../src/compiler.ts';
import type { GleamCompiler } from '../src/compiler.ts';
import { VENDOR_DIRECTORY, vendorLayout, vendorPaths } from '../src/vendor.ts';

let compiler: GleamCompiler;

beforeAll(async () => {
  compiler = await loadGleamCompiler(vendorPaths);
});

afterAll(() => compiler.dispose());

const DOUBLED = 'import gleam/list\n\npub fn main() {\n  list.map([1, 2, 3], fn(x) { x * 2 })\n}\n';

describe('Gleam compiler', () => {
  it('should compile a module against the stdlib from the cache', () => {
    expect(compiler.usesCache).toBe(true);
    const result = compiler.compile(DOUBLED);
    expect(result.ok && result.code).toContain('from "./gleam/list.mjs"');
  });

  it("should give the compiler's report for an error, then compile the next source as if nothing happened", () => {
    const failed = compiler.compile('pub fn main() {\n  1 + "a"\n}\n');
    expect(failed.ok).toBe(false);
    expect(failed.ok ? '' : failed.error).toContain('/src/main.gleam:2:');
    expect(compiler.compile(DOUBLED).ok).toBe(true);
  });

  it("should pass on the compiler's warnings with the code", () => {
    const result = compiler.compile('pub fn main() {\n  let unused = 1\n  Nil\n}\n');
    expect(result.ok).toBe(true);
    expect(result.warnings.join('\n')).toMatch(/unused/i);
  });

  // Gleam on the BEAM: a second project, with the packages a BEAM tab may import.
  it('should compile for Erlang with gleam_erlang from its own cached project, which JavaScript does not see', () => {
    const processCode = 'import gleam/erlang/process\n\npub fn main() {\n  process.self()\n}\n';
    const erlang = compiler.compile(processCode, 'erlang');
    expect(erlang.ok && erlang.code).toContain('-spec main() -> gleam@erlang@process:pid_().');
    expect(compiler.usesCacheFor('erlang')).toBe(true);
    const javascript = compiler.compile(processCode, 'javascript');
    expect(javascript.ok ? '' : javascript.error).toContain('Unknown module');
    // An error for one target leaves the other's next compile alone.
    expect(compiler.compile(DOUBLED, 'erlang').ok).toBe(true);
    expect(compiler.compile(DOUBLED).ok).toBe(true);
  });

  it('should go on without the cache when it cannot be read', async () => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'iskorka-gleam-vendor-'));
    try {
      cpSync(VENDOR_DIRECTORY, root, { recursive: true });
      const broken = vendorLayout(root);
      for (const file of readdirSync(broken.stdlibCache)) writeFileSync(path.join(broken.stdlibCache, file), 'not a cache');
      const fallback = await loadGleamCompiler(broken);
      expect(fallback.usesCache).toBe(false);
      expect(fallback.compile(DOUBLED).ok).toBe(true);
      fallback.dispose();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
