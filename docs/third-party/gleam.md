# Gleam: what ships with the app, and its licenses

Gleam tabs run on vendored files: `packages/engine-gleam/vendor/`, and `Resources/gleam/` in the built app. `scripts/vendor-gleam.mjs` puts them there and checks every download against a pinned sha256. The license texts are in the same place, in `licences/`, and go into the build.

| What | Version | Source | License | File in `licences/` |
|---|---|---|---|---|
| compiler-wasm (`gleam_wasm.js`, `gleam_wasm_bg.wasm`) | 1.18.1 | gleam-lang/gleam release | Apache-2.0 | `gleam-LICENCE` |
| Rust crates inside the wasm | see below | — | various | `gleam-licences.html` (from the v1.18.1 release) |
| JS prelude (`prelude.mjs`) | 1.18.1 | `compiler-core/templates` | Apache-2.0 | `gleam-LICENCE` |
| gleam_stdlib: sources, compiler cache, JS | 1.2.0 | Hex | Apache-2.0 | `gleam_stdlib-LICENCE` |
| glance (our fork, `packages/engine-gleam/glance-fork/`) | 7.0.0 | Hex | Apache-2.0 | `glance-LICENCE` |
| glexer | 2.5.0 | Hex | MIT, © 2023 Danielle Maywood | `glexer-LICENSE` |
| splitter | 1.3.0 | Hex | Apache-2.0 (in `gleam.toml`; the package has no license file) | `splitter-LICENCE` — the standard Apache-2.0 text |
| gleam_erlang (BEAM tabs only) | 1.3.0 | Hex | Apache-2.0 | `gleam_erlang-LICENSE` |
| gleam_otp (BEAM tabs only) | 1.3.0 | Hex | Apache-2.0 | `gleam_otp-LICENCE` |

None of the components has a NOTICE file.

**BEAM tabs** take the Erlang of three packages from the native build of the same compiler version: `vendor/erlang/erl/`, both the generated code and the FFI. The app ships no `.beam` files for them: the runner of Elixir tabs compiles these `.erl` files together with itself on the user's OTP (`engines/beam/mix.exs`, `BEAM_RUNNER_GLEAM_ERL`), because a `.beam` built by one OTP may not load on another. `vendor/erlang/labels.json` is the table of record labels; `scripts/vendor-gleam.mjs` builds it from the packages' sources.

**Crates inside the wasm.** From the paths in the binary (a lower bound):

| License | Crates |
|---|---|
| MPL-2.0 | `im`, `sized-chunks`, `bitmaps`, `pubgrub` — sources on crates.io |
| BSD-3-Clause | `sourcemap` |
| BSL-1.0 | `xxhash-rust` |
| Apache-2.0 AND ISC | `ring` |
| MIT, Apache-2.0 or Unlicense | the rest |

The full list, with the texts, is `gleam-licences.html`. There is no copyleft stronger than MPL-2.0. MPL-2.0 works per file: the binary may be distributed as long as it says where the sources are.

**The glance fork** is a modified work under Apache-2.0. The changes are in `glance-fork/glance.patch`; a notice about them sits at the top of the modified `glance.gleam` (Apache-2.0 §4(b)).

The first table is also what the app's Settings → About says about each file in `licences/`, and the crates table is its note on `gleam-licences.html`: `scripts/generate-third-party-notices.mjs` reads them on every build and fails on a file the table does not list.

Add a new version of the compiler or of a package only with an entry here and a rerun of `node scripts/vendor-gleam.mjs`. `packages/engine-gleam/test/vendor.test.ts` checks the files against the manifest, and `e2e/packaged.spec.ts` checks them against the build.
