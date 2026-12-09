import { describe, expect, it } from 'vitest';

import { needsArrowCursor } from '../src/main/arrow-cursor.ts';

describe('needsArrowCursor', () => {
  it.each([
    ['macOS 26.0.1', 'darwin', '26.0.1'],
    ['macOS 27', 'darwin', '27.0'],
  ] as const)('should keep to the arrow on %s', (_name, platform, version) => {
    expect(needsArrowCursor(platform, version, undefined)).toBe(true);
  });

  it.each([
    ['macOS 15.6', 'darwin', '15.6'],
    ['Windows', 'win32', '10.0.26100'],
    ['Linux', 'linux', '6.8.0'],
  ] as const)('should keep all cursors on %s', (_name, platform, version) => {
    expect(needsArrowCursor(platform, version, undefined)).toBe(false);
  });

  it('should follow ISKORKA_ARROW_CURSOR over the system', () => {
    expect(needsArrowCursor('linux', '6.8.0', '1')).toBe(true);
    expect(needsArrowCursor('darwin', '26.0.1', '0')).toBe(false);
  });
});
