# glance fork

[glance](https://github.com/lpil/glance) 7.0.0 (Apache-2.0, by Louis Pilfold) is a Gleam parser written in Gleam. A Gleam tab parses the script with it to know every top-level statement and its span.

`glance.patch` holds every change, made against glance 7.0.0 from Hex. `scripts/vendor-gleam.mjs` applies it and builds glance, glexer 2.5.0 (MIT) and splitter 1.3.0 (Apache-2.0) together with the stdlib. The resulting JavaScript is in `vendor/js/library/`.

What the patch changes:

1. **`script(src)`** parses statements at the top level too. Imports, types, `const`s and functions are parsed there as well. All items come back in source order: `ScriptImport`, `ScriptCustomType`, `ScriptTypeAlias`, `ScriptConstant`, `ScriptFunction`, `ScriptStatement`. Each definition goes through glance's module parser, each statement through its `statement`.
2. **Spans in the lexer's units.** On JavaScript, glexer counts positions in UTF-16 code units, while glance added the `string.byte_size` of the ends to them. The units got mixed: after `"привет🎉"` the end drifted by 8. Now `source_length` counts the lengths: `.length` on JavaScript (`glance_fork_ffi.mjs`), bytes on Erlang, as before. Spans match the editor's positions.

The top of `glance.gleam` carries a notice of the changes, as Apache-2.0 §4(b) requires.

To update: apply the patch to the new glance version, fix the conflicts, take a fresh `diff -ruN a b > glance.patch` and rerun `node scripts/vendor-gleam.mjs`.
