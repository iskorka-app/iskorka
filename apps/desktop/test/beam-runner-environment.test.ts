import path from 'node:path';
import { describe, expect, it } from 'vitest';

import { runnerEnvironment } from '../src/main/beam/beam-service.ts';

describe('runner environment', () => {
  it("should give the VM the toolchain's PATH and the app's own Mix and Hex folders", () => {
    const packages = path.join('data', 'elixir-packages');
    expect(runnerEnvironment({ pathEnv: '/opt/elixir/bin' }, packages)).toEqual({
      PATH: '/opt/elixir/bin',
      MIX_HOME: path.join(packages, 'mix-home'),
      HEX_HOME: path.join(packages, 'hex-home'),
      MIX_INSTALL_DIR: path.join(packages, 'installs'),
    });
  });
});
