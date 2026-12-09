# npm installer: sources and licenses

Packages from npm are installed with npm's libraries, without the npm CLI (Artistic-2.0): `@npmcli/arborist` and `pacote`, both under ISC. Their dependencies go through the license check like any other production dependency.

The app's Settings → About lists every production dependency it ships, bundled or not, with its license, notice and third-party notice files. `scripts/generate-third-party-notices.mjs` writes that list on every build, from the same pnpm report the license check reads, so it needs no upkeep by hand.

## Exceptions

| Package | License | What it is | Terms |
|---|---|---|---|
| `spdx-exceptions` | CC-BY-3.0 | A JSON list of SPDX exception identifiers. It comes in through `@npmcli/package-json`; arborist and pacote do not work without it | Attribution: "SPDX License Exceptions list, Copyright © 2010-2015 Linux Foundation and its Contributors, CC BY 3.0 Unported". The app shows it with the package in Settings → About |

A production dependency whose license is not on the allowlist passes the license check only through a per-package exception in `scripts/license-policy.json`.
