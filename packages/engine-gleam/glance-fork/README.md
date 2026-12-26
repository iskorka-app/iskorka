# glance fork

[glance](https://github.com/lpil/glance) 7.0.0 (Apache-2.0, by Louis Pilfold) is a Gleam parser written in Gleam. A Gleam tab parses the script with it to know every top-level statement and its span.

`glance.patch` holds every change, made against glance 7.0.0 from Hex. `glexer.patch` does the same for its lexer, glexer 2.5.0 (MIT). `scripts/vendor-gleam.mjs` applies both and builds glance, glexer and splitter 1.3.0 (Apache-2.0) together with the stdlib. The resulting JavaScript is in `vendor/js/library/`.

What `glance.patch` changes:

1. **`script(src)`** parses statements at the top level too. Imports, types, `const`s and functions are parsed there as well. All items come back in source order: `ScriptImport`, `ScriptCustomType`, `ScriptTypeAlias`, `ScriptConstant`, `ScriptFunction`, `ScriptStatement`. Each definition goes through glance's module parser, each statement through its `statement`.
2. **Spans in the lexer's units.** On JavaScript, glexer counts positions in UTF-16 code units, while glance added the `string.byte_size` of the ends to them. The units got mixed: after `"привет🎉"` the end drifted by 8. Now `source_length` counts the lengths: `.length` on JavaScript (`glance_fork_ffi.mjs`), bytes on Erlang, as before. Spans match the editor's positions.

What `glexer.patch` changes: right after a name or a number the lexer took any `-` for a minus, so `1->2` and `x-.y`, which the compiler reads, did not parse. Now `->` and `-.` stay whole there. As of 2026-12-26 neither the newest release (2.5.0) nor the main branch of [glexer](https://github.com/DanielleMaywood/glexer) does; drop the patch once a release reads them.

The top of `glance.gleam` carries a notice of the changes, as Apache-2.0 §4(b) requires; `glexer.gleam` has one too.

To update: apply a patch to the new version of its package, fix the conflicts, take a fresh `diff -ruN a b` into the patch and rerun `node scripts/vendor-gleam.mjs`.
