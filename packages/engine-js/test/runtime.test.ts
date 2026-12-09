import { describe, expect, it } from 'vitest';

describe('engine-js test runtime', () => {
  it("should run under the Node built into Electron 45", () => {
    expect(process.versions.electron).toMatch(/^45\./);
    expect(process.versions.node).toMatch(/^24\.22\./);
  });
});
