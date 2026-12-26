# Gleam: what ships with the app, and its licenses

Gleam tabs run on vendored files: `packages/engine-gleam/vendor/`, and `Resources/gleam/` in the built app. `scripts/vendor-gleam.mjs` puts them there and checks every download against a pinned sha256. The license texts are in the same place, in `licences/`, and go into the build.

The official `gleam` executable, which installs Hex packages for Gleam tabs and is their language server (`gleam lsp`), is not in git: there is one per platform, ~25 MB each. `scripts/fetch-gleam.mjs` downloads the release archive of a platform, checks it against the sha256 pinned in `vendor/manifest.json` (`nativeGleam`, written by `scripts/vendor-gleam.mjs` with the compiler of the same version) and unpacks it into `packages/engine-gleam/native/<platform>-<arch>/`. Every app build puts its own platform's in `Resources/gleam-bin/` (`apps/desktop/build/after-pack.mjs`).

| What | Version | Source | License | File in `licences/` |
|---|---|---|---|---|
| compiler-wasm (`gleam_wasm.js`, `gleam_wasm_bg.wasm`) | 1.18.1 | gleam-lang/gleam release | Apache-2.0 | `gleam-LICENCE` |
| native `gleam` executable (`gleam-bin/`) | 1.18.1 | gleam-lang/gleam release, the archive of each platform | Apache-2.0 | `gleam-LICENCE` |
| Rust crates inside the wasm and the native gleam | see below | — | various | `gleam-licences.html` (from the v1.18.1 release) |
| Rust crates of gleam's other builds | see below | the SBOMs of the v1.18.1 release | various | `gleam-crates-other-builds.txt` |
| JS prelude (`prelude.mjs`) | 1.18.1 | `compiler-core/templates` | Apache-2.0 | `gleam-LICENCE` |
| gleam_stdlib: sources, compiler cache, JS | 1.3.2 | Hex | Apache-2.0 | `gleam_stdlib-LICENCE` |
| glance (our fork, `packages/engine-gleam/glance-fork/`) | 7.0.0 | Hex | Apache-2.0 | `glance-LICENCE` |
| glexer (with our patch, `packages/engine-gleam/glance-fork/`) | 2.5.0 | Hex | MIT, © 2023 Danielle Maywood | `glexer-LICENSE` |
| splitter | 1.3.0 | Hex | Apache-2.0 (in `gleam.toml`; the package has no license file) | `splitter-LICENCE` — the standard Apache-2.0 text |
| gleam_erlang (BEAM tabs only) | 1.3.0 | Hex | Apache-2.0 | `gleam_erlang-LICENSE` |
| gleam_otp (BEAM tabs only) | 1.3.0 | Hex | Apache-2.0 | `gleam_otp-LICENCE` |

None of the components has a NOTICE file.

**BEAM tabs** take the Erlang of three packages from the native build of the same compiler version: `vendor/erlang/erl/`, both the generated code and the FFI. The app ships no `.beam` files for them: the runner of Elixir tabs compiles these `.erl` files together with itself on the user's OTP (`engines/beam/mix.exs`, `BEAM_RUNNER_GLEAM_ERL`), because a `.beam` built by one OTP may not load on another. `vendor/erlang/labels.json` is the table of record labels; `scripts/vendor-gleam.mjs` builds it from the packages' sources.

**Crates inside the wasm and the native gleam.** From the SBOM the release publishes beside the native gleam's archive (`*.sbom.cyclonedx.json`); the wasm's crates, read from the paths in its binary, are among them. `gleam-licences.html` lists the crates of gleam's Linux build only, so `scripts/vendor-gleam.mjs` writes the crates of the SBOMs it leaves out (those of the macOS, Windows and browser builds, and some used only while building) into `gleam-crates-other-builds.txt`, each with its license, whose text is on that page; the vendor run fails on a license it has no text of. Settings → About shows that list with the crates' note:

| License | Crates |
|---|---|
| MPL-2.0 | `im`, `sized-chunks`, `bitmaps`, `pubgrub`, `version-ranges`, `priority-queue` (LGPL-3.0-or-later or MPL-2.0, taken under MPL-2.0) — sources on crates.io |
| BSD-3-Clause | `sourcemap`, `curve25519-dalek`, `x25519-dalek`, `subtle` |
| BSL-1.0 | `xxhash-rust` |
| Apache-2.0 AND ISC | `ring` |
| ISC | `rustls-webpki`, `untrusted`, `aws-lc-rs`, `aws-lc-sys` (with Apache-2.0, MIT and BSD-3-Clause parts) |
| Unicode-3.0 | the `icu_*` crates, `litemap`, `tinystr`, `writeable`, `yoke`, `zerofrom`, `zerotrie`, `zerovec`, `potential_utf` |
| Zlib | `foldhash`, `zlib-rs` |
| CC0-1.0 | `base16` |
| CDLA-Permissive-2.0 | `webpki-root-certs`, the root certificates |
| MIT, Apache-2.0 or Unlicense | the rest |

The full list, with the texts, is `gleam-licences.html`. There is no copyleft stronger than MPL-2.0. MPL-2.0 works per file: the binary may be distributed as long as it says where the sources are. `scripts/check-gleam-licenses.mjs` reads the SBOM of every archive the app takes on each CI run and release: a crate outside the allowlist fails it unless `scripts/license-policy.json` (`crates`) names the crate with its exact license and why it is fine.

**The glance fork** is a modified work under Apache-2.0. The changes are in `glance-fork/glance.patch`; a notice about them sits at the top of the modified `glance.gleam` (Apache-2.0 §4(b)). The lexer under it, glexer (MIT), has a small change of ours too: `glance-fork/glexer.patch`, with a notice at the top of `glexer.gleam`.

The first table is also what the app's Settings → About says about each file in `licences/`, and the crates table is its note on `gleam-licences.html`: `scripts/generate-third-party-notices.mjs` reads them on every build and fails on a file the table does not list.

Add a new version of the compiler or of a package only with an entry here and a rerun of `node scripts/vendor-gleam.mjs`. `packages/engine-gleam/test/vendor.test.ts` checks the files against the manifest and the native gleam's pins against the compiler's version, and `e2e/packaged.spec.ts` checks the files against the build and runs the native gleam it carries.
