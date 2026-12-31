import '@fontsource-variable/jetbrains-mono';
import '@fontsource-variable/jetbrains-mono/wght-italic.css';

import type { CodeFont, Settings } from '../../../shared/settings.ts';
import { monaco } from './monaco.ts';

// The font of the code and the output. JetBrains Mono ships
// with the app (OFL-1.1, docs/third-party/fonts.md); the system choice uses
// whatever monospace font the OS has.

const BUNDLED_FAMILY = 'JetBrains Mono Variable';
const SYSTEM_MONOSPACE = "ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, 'DejaVu Sans Mono', 'Liberation Mono', monospace";

export const CODE_FONT_FAMILIES: Record<CodeFont, string> = {
  'jetbrains-mono': `'${BUNDLED_FAMILY}', ${SYSTEM_MONOSPACE}`,
  system: SYSTEM_MONOSPACE,
};

export type EditorAppearance = Pick<Settings, 'codeFont' | 'fontSize' | 'fontLigatures' | 'lineNumbers' | 'highlightActiveLine' | 'bracketColours' | 'wordWrap'>;

/**
 * Monaco keeps bracket colours in its models, and only the dotted key of its
 * settings reaches them: it drops the nested object its typings ask for.
 */
const bracketColourOptions = (enabled: boolean) => ({ 'bracketPairColorization.enabled': enabled });

export function editorOptions(appearance: EditorAppearance): monaco.editor.IEditorOptions {
  return {
    fontFamily: CODE_FONT_FAMILIES[appearance.codeFont],
    fontSize: appearance.fontSize,
    fontLigatures: appearance.fontLigatures,
    lineNumbers: appearance.lineNumbers ? 'on' : 'off',
    // Monaco reserves five digits; two keep the code still until line 100.
    lineNumbersMinChars: 2,
    // Folding arrows take 16 px between the numbers and the code, room the
    // numbers need anyway. Without numbers the gutter is only the logpoint
    // column, and folding stays on the keyboard.
    showFoldingControls: appearance.lineNumbers ? 'mouseover' : 'never',
    lineDecorationsWidth: appearance.lineNumbers ? 2 : 4,
    renderLineHighlight: appearance.highlightActiveLine ? 'line' : 'none',
    ...bracketColourOptions(appearance.bracketColours),
    // At the editor's width; a wrapped line goes on at its own indentation.
    wordWrap: appearance.wordWrap ? 'on' : 'off',
    wrappingIndent: 'same',
  };
}

/** The same ligature switch Monaco applies to the code, for the output. */
export const fontFeatures = (ligatures: boolean): string => (ligatures ? '"liga" on, "calt" on' : '"liga" off, "calt" off');

let bundledFontLoad: Promise<void> | undefined;

/**
 * Monaco measures glyph widths once per font. Measured before the web font
 * has loaded, the fallback's widths would put the cursor and the output off
 * the text, so the editor measures again once the font is in.
 */
export function remeasureWhenBundledFontLoads(): Promise<void> {
  bundledFontLoad ??= document.fonts
    .load(`16px '${BUNDLED_FAMILY}'`)
    .then(() => monaco.editor.remeasureFonts())
    .catch((error: unknown) => console.error('the editor font did not load; the system monospace font is used', error));
  return bundledFontLoad;
}
