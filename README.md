<a href="https://iskorka.app/#gh-light-mode-only"><img alt="Iskorka. Every line answers back: a TypeScript tab with code on the left and the value of each line on the right." src=".github/banner-light.png"></a><a href="https://iskorka.app/#gh-dark-mode-only"><img alt="Iskorka. Every line answers back: a TypeScript tab with code on the left and the value of each line on the right." src=".github/banner-dark.png"></a>

A scratchpad for JavaScript, TypeScript, Elixir and Gleam. Write a line and its value appears next to it: no `console.log`, no Run button.

**[iskorka.app](https://iskorka.app)** · [Features](https://iskorka.app/features) · [Download](https://github.com/iskorka-app/iskorka/releases/latest)

- **Values as you type.** Every top-level expression shows its value; `//?` shows any expression, even inside a declaration. Console output lands on the line that printed it.
- **Logpoints and an inspector.** Log a line on every pass without touching the code; click a value to open it as a tree.
- **Errors on the right line.** TypeScript checks as you type, and a thrown error shows where it was thrown.
- **Loops you can stop.** Code runs apart from the window you type in; an endless loop never freezes the app.
- **Environments.** Node, a browser page under the output, or both at once. A tab can run in a project folder.
- **npm without Node.** Packages install inside the app with their types. Private registries work through `.npmrc`.
- **Elixir and Gleam.** Elixir runs on your own Erlang/OTP, one VM per tab, with Hex packages through `Mix.install` ([guide](docs/guide/elixir.md)). Gleam runs compiled to JavaScript or on the BEAM; the compiler is built into the app.
- **The everyday parts.** Snippets as files in a folder you choose, file tabs, Prettier, your own shortcuts, 16 themes.

Iskorka (is-KOR-ka) is Russian for "a little spark".

## Install

Builds are on the [latest release](https://github.com/iskorka-app/iskorka/releases/latest). Elixir tabs and Gleam on the BEAM need Elixir 1.18 or newer on Erlang/OTP 27 or newer installed; everything else comes inside the app.

**macOS** 12 or newer, Apple silicon or Intel:

```bash
curl -fsSL https://iskorka.app/install.sh | sh
```

The app is not notarized yet, so a zip downloaded in a browser would be stopped by Gatekeeper; the script downloads it with `curl`, checks its SHA-256 and puts `Iskorka.app` in `/Applications` ([read the script](apps/site/public/install.sh)). When a newer version is out, the app shows the same command; running it again updates the app.

**Windows** 10 or newer, x64: run `Iskorka-Setup-<version>.exe`. It installs for your user, without admin rights. The installer is not signed, so SmartScreen may stop it: click **More info**, then **Run anyway**. Updates download in the background and install on restart.

**Linux**, x64 or arm64, as a `.deb` or an AppImage:

- `.deb`: `sudo apt install ./iskorka_<version>_amd64.deb` (`arm64` on ARM). Updates download in the background; Restart to Update asks for your password.
- AppImage: `chmod +x Iskorka-<version>.AppImage`, then run it. It needs FUSE 2, which Ubuntu 22.04 and newer do not install: `sudo apt install libfuse2t64` (`libfuse2` on 22.04). Updates replace the file on restart, under the new version's name; renamed without a version (`Iskorka.AppImage`), it keeps its name, and a launcher pointing at it keeps working. On Ubuntu 24.04 and newer, AppArmor stops Chromium's sandbox in apps that have no AppArmor profile; the `.deb` installs one, an AppImage cannot. Start the AppImage with `--no-sandbox`, or allow the sandbox until the next reboot with `sudo sysctl -w kernel.apparmor_restrict_unprivileged_userns=0`.

## Running from source

Requirements:

- Node.js 24 or newer.
- pnpm 10 (`corepack enable` installs the version from `packageManager`).
- macOS, Linux or Windows.
- For Elixir tabs and Gleam on the BEAM: Elixir 1.18 or newer on Erlang/OTP 27 or newer.

```bash
pnpm install
pnpm start      # builds the app and opens it as users see it
pnpm dev        # development mode
```

### How development mode differs

- **The UI** loads from Vite's dev server on port `23871` (`strictPort`): if the port is taken, the start fails instead of moving to another port.
- **UI edits** apply live (HMR). Edits to the main process and preload need a restart of `pnpm dev`; `electron-vite dev --watch` rebuilds them but restarts the window.
- **React StrictMode** mounts effects twice. The connection to the engine is built for it: a port is handed out by request id, and a cancelled request does not take it.
- **DevTools** open from View → Toggle Developer Tools. On Windows and Linux the frameless window has no menu bar; the menu opens from the button at the top of the sidebar. The packaged app has no such item.
- **Data** is the same profile `pnpm start` uses: drafts, settings and environment variables are shared. For a clean profile, set a folder: `ISKORKA_USER_DATA_DIR=/tmp/iskorka-dev pnpm dev`.

## Checks

```bash
pnpm typecheck        # TypeScript in every package
pnpm lint             # oxlint, warnings are errors
pnpm test             # unit tests (vitest) and script tests
pnpm build            # build
pnpm test:e2e         # Playwright E2E on the built app
pnpm perf             # performance suite, compared with the baseline
pnpm check:licenses   # licenses of production dependencies
```

E2E and perf start the app in an invisible window: transparent, never focused, without a Dock icon. Tests never touch the system clipboard, dialogs or keychain.

## Releasing

1. Raise `version` in `apps/desktop/package.json`.
2. Run the `release` workflow. It builds every platform, starts each packaged app under test and puts the files into a draft release whose tag will point at the built commit.
3. Write the release notes and publish the draft. Publishing creates the tag; the install script and the apps' update checks see only published releases.
4. Update the site where the release changes what it says: the features and their pictures in `apps/site/public/features.html`, and what is no longer Soon. A push to main publishes it ([apps/site](apps/site/README.md)). The version and date on its pages need no edit: publishing the release publishes the site again with them. Check that iskorka.app shows the new version; if not, run the `site` workflow.
5. Run the `update-check` workflow with the previous version. It installs that version on Windows and Linux and checks that it updates itself to the new one.

## npm packages

Packages install into the app's package store (the Packages panel in the sidebar) through npm's libraries; neither a system Node nor npm is needed. Install scripts of packages do not run.

- **Where they live:** `<userData>/package-store` (`package.json`, `package-lock.json`, `node_modules`); downloaded tarballs in `<userData>/download-cache`. On macOS `userData` is `~/Library/Application Support/Iskorka`.
- **npm settings** are read as npm reads them: `<userData>/package-store/.npmrc`, then `~/.npmrc` and `npm_config_*` variables. Custom registries, scoped registries, tokens and proxies work.
- **Tokens.** A line `//registry.example.com/:_authToken=${NPM_TOKEN}` takes `NPM_TOKEN` from the app's environment variables (the Environment variables panel, values encrypted) or from the environment the app was started in.
- **Offline**, a package downloaded before installs from the download cache.

## Environment variables

| Variable | What it does |
|---|---|
| `ISKORKA_USER_DATA_DIR` | Profile folder instead of the standard `userData` |
| `ISKORKA_INVISIBLE_WINDOW=1` | The window is transparent, takes no focus and ignores the mouse: for automated runs |
| `ISKORKA_ARROW_CURSOR=1` or `0` | Turns the arrow-only cursor on or off. By default it is on only on macOS 26 and newer, where other cursors flicker ([electron#54817](https://github.com/electron/electron/issues/54817)) |
| `ISKORKA_ERRORS_TO_STDERR=1` | An uncaught exception or unhandled rejection of the main process is also printed to stderr as a `[iskorka:uncaught]` line (it is always logged to `logs/main.log` in the profile and shown as a line in the window, never as Electron's error dialog). The E2E launcher sets it and fails the test on such a line |
| `ISKORKA_TEST_FAIL_STARTUP=load` or `ready` | For tests, and only together with `ISKORKA_ERRORS_TO_STDERR=1`. Main throws while its modules load or once the app is ready, before its window, to check the window that says the app could not start |
| `ISKORKA_UPDATE_FEED` | For tests. A base URL replaces `https://api.github.com` for the update check, which then asks it for the latest release on every platform, run from source too (otherwise only packaged builds check). Any other value turns update checks off; the E2E launcher sets `off`, so no test reaches GitHub |
| `ISKORKA_REAL_MOUSE=1` | For `pnpm test:e2e pointer-flicker`: measures the system cursor on macOS. The window shows on screen and the test takes over the pointer for a few seconds |

## Layout

- `apps/desktop`: the Electron app: main process, preload, the React and Monaco UI, E2E and perf scenarios.
- `apps/site`: the website, static.
- `packages/engine-js`: the JavaScript and TypeScript engine: code instrumentation, the host in a utility process, value serialization.
- `packages/engine-gleam`: Gleam: the bundled compiler, script mode, both targets.
- `packages/engine-protocol`: the protocol between the app and its engines ([docs/protocol](docs/protocol/engine-protocol-v0.1.md)).
- `packages/perf-kit`: measurements and comparison with the baseline.
- `engines/beam`: the BEAM runner behind Elixir tabs and Gleam on the BEAM.
- `docs`: the user guide for Gleam, the engine protocol, third-party licenses.

## License

[MIT](LICENSE)
