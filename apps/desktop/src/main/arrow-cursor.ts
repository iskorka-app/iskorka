// macOS 26 flickers every cursor but the arrow back to the arrow on each mouse
// move in Electron windows: electron/electron#54817, still open in Electron
// 45.4.1. Until it is fixed, the page shows only the arrow there.
// ISKORKA_ARROW_CURSOR=1 or 0 forces the choice, for tests and for
// checking a new Electron with e2e/pointer-flicker.spec.ts.

/** The first macOS with the bug. */
const FIRST_FLICKERING_MACOS = 26;

export function needsArrowCursor(platform: NodeJS.Platform, systemVersion: string, override: string | undefined): boolean {
  if (override === '1') return true;
  if (override === '0') return false;
  return platform === 'darwin' && Number.parseInt(systemVersion, 10) >= FIRST_FLICKERING_MACOS;
}
