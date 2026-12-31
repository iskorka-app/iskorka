import { THEMES } from '../../../shared/themes.ts';
import type { Palette, ThemeDefinition } from '../../../shared/themes.ts';
import { monaco } from '../editor/monaco.ts';
import { readableMuted } from './readable-muted.ts';

/** Monaco token rules want colours without the leading #. */
const bare = (color: string): string => color.replace('#', '');

function monacoTheme({ kind, palette: p }: ThemeDefinition): monaco.editor.IStandaloneThemeData {
  return {
    base: kind === 'dark' ? 'vs-dark' : 'vs',
    inherit: true,
    // Token names of Monaco's TypeScript tokenizer (Monarch).
    rules: [
      { token: '', foreground: bare(p.foreground) },
      { token: 'comment', foreground: bare(p.comment), fontStyle: 'italic' },
      { token: 'keyword', foreground: bare(p.keyword) },
      { token: 'string', foreground: bare(p.string) },
      { token: 'string.escape', foreground: bare(p.regexp) },
      { token: 'number', foreground: bare(p.number) },
      { token: 'regexp', foreground: bare(p.regexp) },
      { token: 'type.identifier', foreground: bare(p.type) },
      { token: 'identifier', foreground: bare(p.foreground) },
      { token: 'delimiter', foreground: bare(p.operator) },
      { token: 'delimiter.bracket', foreground: bare(p.foreground) },
      { token: 'delimiter.parenthesis', foreground: bare(p.foreground) },
      // Square brackets in TypeScript, curly ones in Elixir; without a rule they take the operators' colour.
      { token: 'delimiter.square', foreground: bare(p.foreground) },
      { token: 'delimiter.curly', foreground: bare(p.foreground) },
    ],
    colors: {
      'editor.background': p.background,
      'editor.foreground': p.foreground,
      'editorLineNumber.foreground': p.muted,
      'editorLineNumber.activeForeground': p.foreground,
      'editor.lineHighlightBackground': p.lineHighlight,
      'editor.lineHighlightBorder': p.lineHighlight,
      'editor.selectionBackground': p.selection,
      'editor.inactiveSelectionBackground': p.selection,
      'editorCursor.foreground': p.accent,
      'editorWhitespace.foreground': p.border,
      'editorIndentGuide.background1': p.border,
      'editorIndentGuide.activeBackground1': p.muted,
      'editorGutter.background': p.background,
      'editorWidget.background': p.surface,
      'editorWidget.border': p.border,
      'editorHoverWidget.background': p.surface,
      'editorHoverWidget.border': p.border,
      'editorSuggestWidget.background': p.surface,
      'editorSuggestWidget.border': p.border,
      'editorSuggestWidget.selectedBackground': p.selection,
      // Monaco's own are white and pale blue, for a selection darker than the themes'.
      'editorSuggestWidget.selectedForeground': p.foreground,
      'editorSuggestWidget.selectedIconForeground': p.foreground,
      'editorSuggestWidget.focusHighlightForeground': p.foreground,
      'editorError.foreground': p.error,
      'editorWarning.foreground': p.warning,
      'editor.wordHighlightBackground': p.hover,
      'editor.wordHighlightStrongBackground': p.hover,
      'editor.selectionHighlightBackground': p.hover,
      'editorBracketMatch.background': p.selection,
      'editorBracketMatch.border': p.muted,
      // A name that leads to its definition, and Peek Definition.
      'editorLink.activeForeground': p.accent,
      'peekView.border': p.accent,
      'peekViewTitle.background': p.surface,
      'peekViewTitleLabel.foreground': p.foreground,
      'peekViewTitleDescription.foreground': p.muted,
      'peekViewEditor.background': p.background,
      'peekViewEditorGutter.background': p.background,
      'peekViewEditor.matchHighlightBackground': p.selection,
      'peekViewResult.background': p.surface,
      'peekViewResult.lineForeground': p.foreground,
      'peekViewResult.matchHighlightBackground': p.selection,
      'peekViewResult.selectionBackground': p.hover,
      'peekViewResult.selectionForeground': p.foreground,
      'scrollbarSlider.background': p.hover,
      'scrollbarSlider.hoverBackground': p.selection,
      'scrollbarSlider.activeBackground': p.selection,
    },
  };
}

// Every themed colour of the interface comes from these variables (styles.css).
const CSS_VARIABLES: ReadonlyArray<[string, keyof Palette]> = [
  ['--bg', 'background'],
  ['--surface', 'surface'],
  ['--fg', 'foreground'],
  ['--muted', 'muted'],
  ['--border', 'border'],
  ['--accent', 'accent'],
  ['--selection', 'selection'],
  ['--line-highlight', 'lineHighlight'],
  ['--hover', 'hover'],
  ['--error', 'error'],
  ['--warning', 'warning'],
  ['--syntax-comment', 'comment'],
  ['--syntax-keyword', 'keyword'],
  ['--syntax-string', 'string'],
  ['--syntax-number', 'number'],
  ['--syntax-constant', 'constant'],
  ['--syntax-function', 'function'],
  ['--syntax-type', 'type'],
  ['--syntax-property', 'property'],
  ['--syntax-regexp', 'regexp'],
  ['--syntax-operator', 'operator'],
];

for (const theme of THEMES) monaco.editor.defineTheme(theme.id, monacoTheme(theme));

/** Colours the editor and the whole interface with one theme. */
export function applyTheme(theme: ThemeDefinition): void {
  const root = document.documentElement;
  for (const [variable, key] of CSS_VARIABLES) root.style.setProperty(variable, theme.palette[key]);
  // Lines of words in the muted tone, such as the environment list's descriptions; --muted itself may be too pale for them.
  root.style.setProperty('--muted-text', readableMuted(theme.palette.muted, theme.palette.foreground, theme.palette.surface));
  root.dataset.themeKind = theme.kind;
  root.dataset.theme = theme.id;
  monaco.editor.setTheme(theme.id);
}
