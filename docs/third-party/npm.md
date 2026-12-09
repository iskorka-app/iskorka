# npm installer: sources and licenses

Packages from npm are installed with npm's libraries, without the npm CLI (Artistic-2.0): `@npmcli/arborist` and `pacote`, both under ISC. Their dependencies go through the license check like any other production dependency.

## Exceptions

| Package | License | What it is | Terms |
|---|---|---|---|
| `spdx-exceptions` | CC-BY-3.0 | A JSON list of SPDX exception identifiers. It comes in through `@npmcli/package-json`; arborist and pacote do not work without it | Attribution: "SPDX License Exceptions list, Copyright © 2010-2015 Linux Foundation and its Contributors, CC BY 3.0 Unported". It goes on the app's About → Licenses screen |

A production dependency whose license is not on the allowlist passes the license check only through a per-package exception in `scripts/license-policy.json`.
