import { describe, expect, it } from 'vitest';

import { THEMES } from '../src/shared/themes.ts';
import { contrastRatio, readableMuted } from '../src/renderer/src/theme/readable-muted.ts';

const MIN_TEXT_CONTRAST = 4.5;

describe('readable muted text', () => {
  it('should keep a muted colour that already reads on the surface', () => {
    // GitHub Light: #656d76 on #f6f8fa is 4.93:1.
    expect(readableMuted('#656d76', '#1f2328', '#f6f8fa')).toBe('#656d76');
  });

  it('should move a pale muted colour toward the foreground until it reads', () => {
    // Ayu Light: #abb0b6 on #f3f4f5 is about 2:1.
    const colour = readableMuted('#abb0b6', '#5c6166', '#f3f4f5');
    expect(colour).not.toBe('#abb0b6');
    expect(contrastRatio(colour, '#f3f4f5')).toBeGreaterThanOrEqual(MIN_TEXT_CONTRAST);
  });

  it('should fall back to the foreground when even that does not reach the contrast', () => {
    // Solarized Light's foreground is 3.6:1 on its surface.
    expect(readableMuted('#93a1a1', '#657b83', '#eee8d5')).toBe('#657b83');
  });

  it('should give every theme muted text that reads, or its foreground', () => {
    for (const { id, palette } of THEMES) {
      const colour = readableMuted(palette.muted, palette.foreground, palette.surface);
      const readable = contrastRatio(colour, palette.surface) >= MIN_TEXT_CONTRAST;
      expect(readable || colour === palette.foreground, id).toBe(true);
    }
  });
});
