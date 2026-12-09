import { describe, expect, it } from 'vitest';

import { withoutBundledTypings } from '../src/renderer/src/editor/bundled-typings.ts';

describe('withoutBundledTypings', () => {
  it("should keep a package's own typings and drop the bundled packages it pulls in", () => {
    const files = {
      'file:///node_modules/react-select/dist/index.d.ts': 'select',
      'file:///node_modules/@types/react/index.d.ts': 'react',
      'file:///node_modules/@types/react-dom/client.d.ts': 'react-dom',
      'file:///node_modules/csstype/index.d.ts': 'csstype',
      'file:///node_modules/@types/node/fs.d.ts': 'node',
      'file:///node_modules/@types/react-transition-group/index.d.ts': 'transition',
    };
    expect(Object.keys(withoutBundledTypings(files))).toEqual([
      'file:///node_modules/react-select/dist/index.d.ts',
      'file:///node_modules/@types/react-transition-group/index.d.ts',
    ]);
  });
});
