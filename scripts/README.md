# Scripts

| Script | Status | Purpose | Safe to rerun | Dry-run | Resume | Last reviewed |
|---|---|---|---:|---:|---:|---|
| `scripts/check-gleam-licenses.mjs` | active | Checks the Rust crates inside the native `gleam` and compiler-wasm, read from the SBOMs of the release archives pinned in `packages/engine-gleam/vendor/manifest.json`, against `prod.allow` and the `crates` section of `scripts/license-policy.json` (CI and the release workflow). Exits with code 1 on a violation | yes | not needed, read-only | not needed | 2026-12-22 |
| `scripts/check-licenses.mjs` | active | Checks the licenses of prod and dev dependencies against `scripts/license-policy.json`. Exits with code 1 on a violation | yes | not needed, read-only | not needed | 2026-11-23 |
| `scripts/check-scancode.mjs` | active | Checks a ScanCode scan of the packaged app's files against the `scan` section of `scripts/license-policy.json` (run by the release workflow). Exits with code 1 on a denied license | yes | not needed, read-only | not needed | 2026-12-09 |
| `scripts/fetch-gleam.mjs` | active | Puts the official `gleam` of one platform (the host's by default) into `packages/engine-gleam/native/<platform>-<arch>/`, from the release archive pinned in `packages/engine-gleam/vendor/manifest.json`. Runs before the engine-gleam tests and in every electron-builder build (`apps/desktop/build/after-pack.mjs`) | yes, downloads nothing when the pinned archive's executable is there | not needed, writes only a gitignored folder | not needed, one download of seconds | 2026-12-18 |
| `scripts/generate-third-party-notices.mjs` | active | Writes the third-party notices of the desktop app (name, version, license, homepage and full texts of everything it ships) into one JSON file. Runs on every build of the app (`apps/desktop/build/third-party-notices.ts`) | yes | not needed, writes one build output | not needed, takes under a second | 2026-12-09 |
| `scripts/vendor-gleam.mjs` | active | Puts compiler-wasm, the prelude, the stdlib and the stdlib cache from the native `gleam` of the same version into `packages/engine-gleam/vendor/`, with a sha256 manifest. Lists the crates of the release's SBOMs that `gleam-licences.html` leaves out in `gleam-crates-other-builds.txt`. Applies our patches to glance and glexer. Run it only when versions or patches change, on macOS or Linux | yes | yes (`--dry-run`) | not needed, takes seconds | 2026-12-26 |

## License policy

`scripts/license-policy.json` is the machine-readable license policy. Production dependencies are held to permissive licenses.

- **prod (strict profile).** Only SPDX ids from `allow` are permitted. A package with any other license is added to `exceptions` together with its exact license string and a reason. If the package's license changes later, the exception stops applying.
- **crates.** The Rust crates compiled into the `gleam` the app ships are held to the prod allowlist. A crate outside it is added to `exceptions` by name, with its exact license expression and a reason.
- **dev (soft profile).** Only AGPL and non-commercial licenses are denied. An unrecognized license gives a warning.

Tests: `pnpm test:scripts`.
