/** WCAG AA's minimum contrast for text under 18 px. */
const MIN_TEXT_CONTRAST = 4.5;
/** How far each step moves the muted colour toward the foreground. */
const MIX_STEP = 0.05;

type Rgb = readonly [red: number, green: number, blue: number];

const channel = (hex: string, start: number): number => Number.parseInt(hex.slice(start, start + 2), 16) / 255;
const channels = (hex: string): Rgb => [channel(hex, 1), channel(hex, 3), channel(hex, 5)];
const hexOf = (value: number): string => Math.round(value * 255).toString(16).padStart(2, '0');
const toHex = ([red, green, blue]: Rgb): string => `#${hexOf(red)}${hexOf(green)}${hexOf(blue)}`;

const between = (from: number, to: number, share: number): number => from + (to - from) * share;
const mix = (from: Rgb, to: Rgb, share: number): Rgb => [between(from[0], to[0], share), between(from[1], to[1], share), between(from[2], to[2], share)];

const linear = (value: number): number => (value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4);
const luminance = ([red, green, blue]: Rgb): number => 0.2126 * linear(red) + 0.7152 * linear(green) + 0.0722 * linear(blue);

/** WCAG contrast ratio of two #rrggbb colours. */
export function contrastRatio(first: string, second: string): number {
  const a = luminance(channels(first));
  const b = luminance(channels(second));
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

/**
 * Secondary text that still reads: a theme's muted colour
 * is that of its line numbers and often too pale for words, 2:1 in Ayu Light.
 * It moves toward the foreground until it reaches WCAG AA on `background`;
 * a theme whose foreground falls short too (Solarized Light) gets that.
 */
export function readableMuted(muted: string, foreground: string, background: string): string {
  if (contrastRatio(muted, background) >= MIN_TEXT_CONTRAST) return muted;
  const from = channels(muted);
  const to = channels(foreground);
  for (let share = MIX_STEP; share < 1; share += MIX_STEP) {
    const colour = toHex(mix(from, to, share));
    if (contrastRatio(colour, background) >= MIN_TEXT_CONTRAST) return colour;
  }
  return foreground;
}
