# Fonts: sources and licenses

The default font of the editor and the output is JetBrains Mono. It is bundled with the app, so the app's licenses must list it separately.

| Font | Package | Source | License |
|---|---|---|---|
| JetBrains Mono (variable, upright and italic) | `@fontsource-variable/jetbrains-mono` | github.com/JetBrains/JetBrainsMono | OFL-1.1 |

## OFL-1.1 terms

- **Distribution.** The font may be bundled with the app, but it may not be sold on its own.
- **Copyright and license.** They must ship with the font. The text is in the package's `LICENSE` file and is shown in the app's Settings → About, under Open-source licenses, with the font's name from the table above.
- **Font name.** JetBrains Mono has no Reserved Font Name. Fontsource splits the font into subsets by `unicode-range`; this does not require renaming it.

A production dependency under OFL-1.1 passes the license check only through a per-package exception in `scripts/license-policy.json`.

The system monospace font (the Font setting → System monospace) comes from the OS and is not part of the app.
