// Themes of the app: one palette colours the editor, the
// output and the window chrome. Palettes are taken from each theme's
// published colours; sources and licences are in docs/third-party/themes.md.
// Shared, so main knows the window background before the renderer paints.

export type ThemeKind = 'dark' | 'light';

export interface Palette {
  /** Editor and panes. */
  background: string;
  /** Chrome around them: tab bar, side bar, dialogs, menus. */
  surface: string;
  foreground: string;
  /** Secondary text: line numbers, hints, comments in the UI. */
  muted: string;
  border: string;
  /** Focus, active tab, links, the caret. */
  accent: string;
  selection: string;
  lineHighlight: string;
  /** Translucent hover background. */
  hover: string;
  error: string;
  warning: string;
  // Syntax, in the editor and for values in the output.
  comment: string;
  keyword: string;
  string: string;
  number: string;
  /** true, false, null, undefined. */
  constant: string;
  function: string;
  type: string;
  property: string;
  regexp: string;
  operator: string;
}

export interface ThemeDefinition {
  id: string;
  name: string;
  kind: ThemeKind;
  palette: Palette;
}

export const THEMES: readonly ThemeDefinition[] = [
  {
    id: 'one-dark',
    name: 'One Dark',
    kind: 'dark',
    palette: {
      background: '#282c34', surface: '#21252b', foreground: '#abb2bf', muted: '#5c6370', border: '#181a1f', accent: '#61afef',
      selection: '#3e4451', lineHighlight: '#2c313c', hover: '#ffffff12', error: '#e06c75', warning: '#e5c07b',
      comment: '#5c6370', keyword: '#c678dd', string: '#98c379', number: '#d19a66', constant: '#d19a66', function: '#61afef',
      type: '#e5c07b', property: '#e06c75', regexp: '#56b6c2', operator: '#56b6c2',
    },
  },
  {
    id: 'dracula',
    name: 'Dracula',
    kind: 'dark',
    palette: {
      background: '#282a36', surface: '#21222c', foreground: '#f8f8f2', muted: '#6272a4', border: '#191a21', accent: '#bd93f9',
      selection: '#44475a', lineHighlight: '#323442', hover: '#ffffff14', error: '#ff5555', warning: '#ffb86c',
      comment: '#6272a4', keyword: '#ff79c6', string: '#f1fa8c', number: '#bd93f9', constant: '#bd93f9', function: '#50fa7b',
      type: '#8be9fd', property: '#50fa7b', regexp: '#ff5555', operator: '#ff79c6',
    },
  },
  {
    id: 'monokai',
    name: 'Monokai',
    kind: 'dark',
    palette: {
      background: '#272822', surface: '#1e1f1c', foreground: '#f8f8f2', muted: '#75715e', border: '#141411', accent: '#66d9ef',
      selection: '#49483e', lineHighlight: '#3e3d32', hover: '#ffffff12', error: '#f92672', warning: '#fd971f',
      comment: '#75715e', keyword: '#f92672', string: '#e6db74', number: '#ae81ff', constant: '#ae81ff', function: '#a6e22e',
      type: '#66d9ef', property: '#a6e22e', regexp: '#e6db74', operator: '#f92672',
    },
  },
  {
    id: 'night-owl',
    name: 'Night Owl',
    kind: 'dark',
    palette: {
      background: '#011627', surface: '#010e1a', foreground: '#d6deeb', muted: '#637777', border: '#122d42', accent: '#7e57c2',
      selection: '#1d3b53', lineHighlight: '#0b2942', hover: '#ffffff12', error: '#ef5350', warning: '#ffca28',
      comment: '#637777', keyword: '#c792ea', string: '#ecc48d', number: '#f78c6c', constant: '#ff5874', function: '#82aaff',
      type: '#ffcb8b', property: '#7fdbca', regexp: '#5ca7e4', operator: '#c792ea',
    },
  },
  {
    id: 'nord',
    name: 'Nord',
    kind: 'dark',
    palette: {
      background: '#2e3440', surface: '#2b303b', foreground: '#d8dee9', muted: '#616e88', border: '#3b4252', accent: '#88c0d0',
      selection: '#434c5e', lineHighlight: '#3b4252', hover: '#ffffff10', error: '#bf616a', warning: '#ebcb8b',
      comment: '#616e88', keyword: '#81a1c1', string: '#a3be8c', number: '#b48ead', constant: '#81a1c1', function: '#88c0d0',
      type: '#8fbcbb', property: '#8fbcbb', regexp: '#ebcb8b', operator: '#81a1c1',
    },
  },
  {
    id: 'tokyo-night',
    name: 'Tokyo Night',
    kind: 'dark',
    palette: {
      background: '#1a1b26', surface: '#16161e', foreground: '#a9b1d6', muted: '#565f89', border: '#101014', accent: '#7aa2f7',
      selection: '#283457', lineHighlight: '#1e202e', hover: '#ffffff10', error: '#f7768e', warning: '#e0af68',
      comment: '#565f89', keyword: '#bb9af7', string: '#9ece6a', number: '#ff9e64', constant: '#ff9e64', function: '#7aa2f7',
      type: '#2ac3de', property: '#73daca', regexp: '#b4f9f8', operator: '#89ddff',
    },
  },
  {
    id: 'ayu-dark',
    name: 'Ayu Dark',
    kind: 'dark',
    palette: {
      background: '#0b0e14', surface: '#0d1017', foreground: '#bfbdb6', muted: '#5c6773', border: '#1b1f29', accent: '#e6b450',
      selection: '#273747', lineHighlight: '#131721', hover: '#ffffff0f', error: '#d95757', warning: '#e6b673',
      comment: '#5c6773', keyword: '#ff8f40', string: '#aad94c', number: '#d2a6ff', constant: '#d2a6ff', function: '#ffb454',
      type: '#59c2ff', property: '#f07178', regexp: '#95e6cb', operator: '#f29668',
    },
  },
  {
    id: 'ayu-mirage',
    name: 'Ayu Mirage',
    kind: 'dark',
    palette: {
      background: '#1f2430', surface: '#191e2a', foreground: '#cbccc6', muted: '#5c6773', border: '#101521', accent: '#ffcc66',
      selection: '#34455a', lineHighlight: '#191e2a', hover: '#ffffff10', error: '#ff3333', warning: '#ffa759',
      comment: '#5c6773', keyword: '#ffa759', string: '#bae67e', number: '#d4bfff', constant: '#d4bfff', function: '#ffd580',
      type: '#73d0ff', property: '#f28779', regexp: '#95e6cb', operator: '#f29e74',
    },
  },
  {
    id: 'shades-of-purple',
    name: 'Shades of Purple',
    kind: 'dark',
    palette: {
      background: '#2d2b55', surface: '#1e1e3f', foreground: '#ffffff', muted: '#a599e9', border: '#1e1e3f', accent: '#fad000',
      selection: '#5c4b9a', lineHighlight: '#1f1f41', hover: '#ffffff14', error: '#ec3a37', warning: '#fad000',
      comment: '#b362ff', keyword: '#ff9d00', string: '#a5ff90', number: '#ff628c', constant: '#ff628c', function: '#fad000',
      type: '#9effff', property: '#9effff', regexp: '#ff628c', operator: '#ff9d00',
    },
  },
  {
    id: 'synthwave-84',
    name: "SynthWave '84",
    kind: 'dark',
    palette: {
      background: '#262335', surface: '#171520', foreground: '#f0eff1', muted: '#848bbd', border: '#34294f', accent: '#ff7edb',
      selection: '#463465', lineHighlight: '#2e2742', hover: '#ffffff14', error: '#fe4450', warning: '#fede5d',
      comment: '#848bbd', keyword: '#fede5d', string: '#ff8b39', number: '#f97e72', constant: '#f97e72', function: '#36f9f6',
      type: '#fe4450', property: '#ff7edb', regexp: '#72f1b8', operator: '#fede5d',
    },
  },
  {
    id: 'catppuccin-mocha',
    name: 'Catppuccin Mocha',
    kind: 'dark',
    palette: {
      background: '#1e1e2e', surface: '#181825', foreground: '#cdd6f4', muted: '#6c7086', border: '#11111b', accent: '#cba6f7',
      selection: '#45475a', lineHighlight: '#2a2b3c', hover: '#ffffff10', error: '#f38ba8', warning: '#f9e2af',
      comment: '#9399b2', keyword: '#cba6f7', string: '#a6e3a1', number: '#fab387', constant: '#fab387', function: '#89b4fa',
      type: '#f9e2af', property: '#b4befe', regexp: '#f5c2e7', operator: '#89dceb',
    },
  },
  {
    id: 'github-dark',
    name: 'GitHub Dark',
    kind: 'dark',
    palette: {
      background: '#0d1117', surface: '#010409', foreground: '#e6edf3', muted: '#7d8590', border: '#30363d', accent: '#2f81f7',
      selection: '#1f3a5f', lineHighlight: '#161b22', hover: '#ffffff12', error: '#f85149', warning: '#d29922',
      comment: '#8b949e', keyword: '#ff7b72', string: '#a5d6ff', number: '#79c0ff', constant: '#79c0ff', function: '#d2a8ff',
      type: '#ffa657', property: '#79c0ff', regexp: '#7ee787', operator: '#ff7b72',
    },
  },
  {
    id: 'github-light',
    name: 'GitHub Light',
    kind: 'light',
    palette: {
      background: '#ffffff', surface: '#f6f8fa', foreground: '#1f2328', muted: '#656d76', border: '#d0d7de', accent: '#0969da',
      selection: '#add6ff', lineHighlight: '#f3f5f7', hover: '#0000000a', error: '#cf222e', warning: '#9a6700',
      comment: '#6e7781', keyword: '#cf222e', string: '#0a3069', number: '#0550ae', constant: '#0550ae', function: '#8250df',
      type: '#953800', property: '#0550ae', regexp: '#116329', operator: '#cf222e',
    },
  },
  {
    id: 'solarized-light',
    name: 'Solarized Light',
    kind: 'light',
    palette: {
      background: '#fdf6e3', surface: '#eee8d5', foreground: '#657b83', muted: '#93a1a1', border: '#ddd6c1', accent: '#268bd2',
      selection: '#e6dfcb', lineHighlight: '#f5efdc', hover: '#0000000a', error: '#dc322f', warning: '#cb4b16',
      comment: '#93a1a1', keyword: '#859900', string: '#2aa198', number: '#d33682', constant: '#b58900', function: '#268bd2',
      type: '#b58900', property: '#268bd2', regexp: '#dc322f', operator: '#859900',
    },
  },
  {
    id: 'ayu-light',
    name: 'Ayu Light',
    kind: 'light',
    palette: {
      background: '#fcfcfc', surface: '#f3f4f5', foreground: '#5c6166', muted: '#abb0b6', border: '#e7e8e9', accent: '#ff9940',
      selection: '#d1e4f4', lineHighlight: '#f2f2f2', hover: '#0000000a', error: '#f51818', warning: '#fa8d3e',
      comment: '#abb0b6', keyword: '#fa6e32', string: '#86b300', number: '#a37acc', constant: '#a37acc', function: '#f2ae49',
      type: '#399ee6', property: '#f07171', regexp: '#4cbf99', operator: '#ed9366',
    },
  },
  {
    id: 'catppuccin-latte',
    name: 'Catppuccin Latte',
    kind: 'light',
    palette: {
      background: '#eff1f5', surface: '#e6e9ef', foreground: '#4c4f69', muted: '#8c8fa1', border: '#dce0e8', accent: '#8839ef',
      selection: '#ccd0da', lineHighlight: '#e6e9ef', hover: '#0000000a', error: '#d20f39', warning: '#df8e1d',
      comment: '#7c7f93', keyword: '#8839ef', string: '#40a02b', number: '#fe640b', constant: '#fe640b', function: '#1e66f5',
      type: '#df8e1d', property: '#7287fd', regexp: '#ea76cb', operator: '#04a5e5',
    },
  },
];

/** The setting value that follows the OS appearance with a light and a dark theme. */
export const SYSTEM_THEME = 'system';
export const DEFAULT_DARK_THEME = 'one-dark';
export const DEFAULT_LIGHT_THEME = 'github-light';

export const THEME_IDS: readonly string[] = THEMES.map((theme) => theme.id);

export function themeById(id: string): ThemeDefinition | undefined {
  return THEMES.find((theme) => theme.id === id);
}

export interface ThemeChoice {
  /** A theme id, or SYSTEM_THEME. */
  theme: string;
  lightTheme: string;
  darkTheme: string;
}

/** The theme in effect: the chosen one, or the light or dark one of the system pair. */
export function resolveTheme({ theme, lightTheme, darkTheme }: ThemeChoice, systemIsDark: boolean): ThemeDefinition {
  const id = theme === SYSTEM_THEME ? (systemIsDark ? darkTheme : lightTheme) : theme;
  return themeById(id) ?? (themeById(systemIsDark ? DEFAULT_DARK_THEME : DEFAULT_LIGHT_THEME) as ThemeDefinition);
}
