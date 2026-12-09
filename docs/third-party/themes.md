# Themes: sources and licenses

The app's themes (`apps/desktop/src/shared/themes.ts`) are our own palettes, carried over from the published colors of each theme. The mapping to Monaco tokens and interface colors is ours (`apps/desktop/src/renderer/src/theme/apply-theme.ts`). We do not copy the themes' code, but we do take their colors, so we list the source and license of each.

| Theme | Palette source | License |
|---|---|---|
| One Dark | Atom One Dark (github.com/atom/atom, packages/one-dark-syntax) | MIT |
| Dracula | draculatheme.com, github.com/dracula/dracula-theme | MIT |
| Monokai | VS Code's built-in Monokai theme (github.com/microsoft/vscode, extensions/theme-monokai) | MIT |
| Night Owl | github.com/sdras/night-owl-vscode-theme | MIT |
| Nord | nordtheme.com, github.com/nordtheme/nord | MIT |
| Tokyo Night | github.com/enkia/tokyo-night-vscode-theme | MIT |
| Ayu Dark, Ayu Mirage, Ayu Light | github.com/ayu-theme/ayu-colors | MIT |
| Shades of Purple | github.com/ahmadawais/shades-of-purple-vscode | MIT |
| SynthWave '84 | github.com/robb0wen/synthwave-vscode | MIT |
| Catppuccin Mocha, Catppuccin Latte | catppuccin.com/palette, github.com/catppuccin/catppuccin | MIT |
| GitHub Dark, GitHub Light | github.com/primer/github-vscode-theme | MIT |
| Solarized Light | ethanschoonover.com/solarized, github.com/altercation/solarized | MIT |

Add a new theme only if it has an open license, and only with an entry here. The table is the list of palettes in the app's Settings → About (`scripts/generate-third-party-notices.mjs` reads it), and its test checks that every theme of the app has a row.
