# Engine protocol

The current version is **0.4** (`PROTOCOL_VERSION`); the changes since 0.1 are listed under "Versions". The file is named after the first version so that links to it keep working.

v0.1 was frozen on 2026-11-23. The types and constants live in `packages/engine-protocol/src/messages.ts`; contract tests in `packages/engine-js/test/engine-host.test.ts` pin down the behavior. Any change to the shape of a message means a new protocol version (`PROTOCOL_VERSION`) and an entry here.

The protocol grew out of what the JavaScript engine needed. An early draft written for Elixir and Gleam served only as a cross-check; the differences from it are listed below.

## Transport

- JSON-RPC 2.0. The transport is abstract (`Transport` in `json-rpc.ts`).
- **MessagePort** — for engines inside the app. Messages are objects, not strings: the port clones them itself. Three kinds of port: Node `worker_threads` (tests), Electron `MessagePortMain` (the engine host in a `utilityProcess`), DOM (the renderer). The main process takes no part in the exchange: the port leads from the renderer straight to the tab's engine host.
- **stdio** (since 0.4, `stdio.ts`) — for engines that run as a separate process (the BEAM runner).
  - **Frame:** ASCII headers `Content-Length: N` (the body length in UTF-8 bytes), an empty line, then the body: compact JSON with no line breaks of its own. The reader assembles a frame from chunks of any size and accepts several frames in one chunk; it skips unknown headers.
  - **Channels:** requests go to the engine's stdin; responses come from a separate channel, fd 3. The engine's stdout and stderr are raw output: the host always reads them (otherwise the process stalls on a full pipe) and shows them as entries without a line.
  - **Windows:** fd 3 cannot be opened there (`:ebadf` in the BEAM), so responses go through fd 1 (`--protocol-fd 1`) together with the raw output. The reader hands over bytes outside frames separately and looks for the next `Content-Length:`. On Windows the BEAM's stdin turns `\r\n` into `\n` per read chunk, so the host writes headers there with `\n` only; the reader accepts both.
  - **Process:** when stdin closes, the engine exits; an exit or a closed channel during work is a crash (the current run is `failed`, the next one starts a new process); exit code 3 means the engine itself asks for a new process, which is not a crash.

## Methods and notifications

| Direction | Message | Kind | Content |
|---|---|---|---|
| client → engine | `initialize` | request | `{ protocolVersion }` → `{ protocolVersion, engine: { id, version }, capabilities }` |
| client → engine | `run` | request | `{ runId, code, logpoints?, loopGuard? }` → the response arrives **when the run has finished**: `{ status, durationMs }` |
| client → engine | `$/cancelRequest` | notification | `{ id }` — the id of the `run` request; the run stops and responds with `status: 'stopped'` |
| client → engine | `value/expand` (since 0.2) | request | `{ runId, handle, offset?, limit? }` → `{ kind: 'children', total, children: [{ name?, key?, value }] }` or `{ kind: 'value', value, threw? }`; an expired handle is error `-32001` (`valueExpired`) |
| engine → client | `run/entries` | notification | `{ runId, entries, dropped? }` — batches roughly every 16 ms |
| engine → client | `run/error` | notification | `{ runId, error: { kind, name, message, stack?, line?, column? } }` |
| engine → client | `run/diagnostics` | notification | `{ runId, diagnostics: [{ line, message, severity?, column?, source? }] }` — instrumentation warnings, and since 0.4 compiler diagnostics too. Each notification replaces the whole list. Since 0.4 it may arrive after the response to `run`: a BEAM run sends it once, after the type check, even when it is empty |

**`capabilities`** of the JS engine: `languages: ['typescript', 'javascript']`, `environments` — the environment of its host (`node`, `browser` or `browser-node`), `magicComments: { line: '//?', inline: '/*?*/' }`, `logpoints: true`, `loopGuard: true` and `lazyValues: true` (since 0.2), `cancel: 'terminate'`. Of the BEAM engine: `languages: ['elixir']`, `environments: ['beam']`, `magicComments: { line: '#?' }`, `logpoints: true`, `loopGuard: false` (there are no loops, and the preemptive scheduler keeps a process from hanging), `lazyValues: true`, `cancel: 'terminate'`. Since 0.4, `magicComments`, each of its forms, and `cancel` are optional: an engine without them does not promise them.

## Semantics

- **A run** lasts while the code has unfinished work (timers, sockets). Since 0.4, engines that run as a separate process (BEAM) and the Browser environment follow the shared rule below: the run responds once the top level has finished. Statuses: `completed` — finished on its own; `failed` — an uncaught error; `stopped` — cancelled; `superseded` — the same client's next `run` replaced it. No notifications of a superseded or stopped run arrive after that.
  - **BEAM** (0.4) — the same rule: processes the code started (`spawn`, `Agent`, `GenServer`, timers) live until the next `run` and send entries of this run after the response; the next `run` kills them. A `CompileError` from a `defmodule` body, when code above it has already produced entries, is a `runtime` error; `syntax` is used only when nothing ran. The engine ignores `$/cancelRequest` after the response to `run`. The type check (a second compilation of the code as a function body) takes as long as the run itself, so it happens after the response: a completed or failed run sends `run/diagnostics` once, when the check is ready, even if empty; a stopped or superseded run sends none.
  - **Browser environment** (a clarification; message shapes did not change). The code lives in a web page, whose timers and event handlers never end. So the run responds `completed` or `failed` when the module body has finished, including top-level await. The page stays alive until the next `run`: its timers and events send `run/entries` and `run/error` of this run even after the response. The client does not change the run's status because of them.
- **Entry** (`Entry`): `{ line, source, level?, value?, args? }`.
  - `line` — the line of the tab's code (from 1), or `null` for an entry without a line (library output);
  - `source` — `auto-log | magic-comment | logpoint | console`;
  - `value` — the probe's value tree; `args` — the console arguments; `level` — the console level.
  - **Since 0.4 — a term in a console entry:** a console entry may carry both `args` and `value`. Then `args` is the printed text (the `IO.inspect` label, the `dbg` code) and `value` is the term the code asked to show. The client writes it as a value: in Elixir notation a string keeps its quotes, so `IO.inspect("hi")` looks different from `IO.puts("hi")`. Without a label there are no `args`. The JS engine does not send this.
- **Dropped entries.** The engine keeps at most 1000 entries per probe and 10,000 per run. The rest are only counted: `dropped` holds running totals per line (`{ line, count }`).
- **Error.** `kind: 'syntax'` — the code did not parse and nothing ran (the client shows the previous entries as stale); `kind: 'runtime'` — an error during execution. `line`/`column` — the position in the tab's code: from the parser for a syntax error, and the first stack frame in the tab's code for a runtime error. `stack` is for people to read (the app's inspector): frames of the tab's code and of what it called, without the engine's own frames below them. The JS engine names the tab's file by its name only (`__entry__.tsx:3:5`) and does not send Node's internal frames; the BEAM engine uses `tab.exs:3`.
- **Loop guard** (`loopGuard`, since 0.2): `{ timeMs?, iterations? }`. A loop is interrupted with a `LoopGuardError` (`kind: 'runtime'`) if it runs longer than `timeMs` without yielding to the event loop, or if it makes more than `iterations` iterations in one execution. The error's `line` is the line of the loop itself. Time the loop spends waiting between iterations (`await` on a timer) does not count. Without `loopGuard` loops are not instrumented: only cancellation is left.
- **Value tree** (`ValueNode`) — a preview taken at the moment of the entry: depth 2, up to 100 elements, strings up to 10,000 characters, the full size always given. It is taken without running user code. Kinds: `undefined, null, boolean, number, bigint, string, symbol, function, date, regexp, error, promise, array, set, map, object, getter, circular, opaque`, and since 0.3 also `node` — a DOM node in environments with a page: its name, attributes, short text, number of children, and a `handle` to expand the children.
  - **Since 0.4 — BEAM kinds:** `atom` `{ text }` in Elixir notation (`:ok`, `String`; `nil`, `true`, `false` arrive as `null` and `boolean`); `tuple` `{ size, items?, handle? }`; `bytes` `{ byteLength, items?, handle? }` — a binary that is not UTF-8 (a bitstring that is not made of whole bytes stays `opaque`, with its size in bits); `ref` `{ typeName: 'PID' | 'Reference' | 'Port', text }`. A struct is an `object` with a `typeName`. Integers and floats are `number`, as text in the language's notation (`1`, `1.0`, a big integer in full).
  - **Since 0.4 — fields:** `repr` on `object` — a ready-made notation from the engine (`1..3`, `~D[2026-11-24]`, `#MapSet<[1]>`); the client shows it instead of the fields. The BEAM engine takes it from `Inspect` only for modules from files, not from the tab's code, so that the preview does not run user code. `byteLength` on `string` — when the engine does not count characters (BEAM strings over 1 MiB). `hint: 'charlist' | 'keyword'` on `array`.
  - **Since 0.4 — error code `engineUnavailable` (−32002):** the engine cannot work on this machine (no suitable Elixir for the BEAM); `message` says why.
  - **Since 0.4 — diagnostics:** `severity` (`error`, `warning`, `hint`; without it, a warning), `column` (UTF-16, from 0), `source` (`compiler` or `instrumentation`).
- **Lazy expansion** (since 0.2). A container that the preview cut off by depth or by element count, and every getter, gets a `handle`. `value/expand` returns a page of children: 100 by default, at most 1000. Each child is shown as one level below the root: its own children are visible, its grandchildren are cut off again with a `handle`. For a getter it returns what the getter returned, and if the getter threw, an error with `threw: true`. This is the only place where user code is called at the client's request. Values live while the run is current: after a run whose preview has handles finishes, the engine keeps its values until the next `run` supersedes it. A stopped or superseded run answers `valueExpired`. For a failed run it depends on the engine (0.4): JS answers `valueExpired`, BEAM keeps the values until the next `run`; the client accepts both answers.

## BEAM runner methods outside the protocol

The protocol's client (the renderer) does not see them: the tab's host calls them, and the host itself talks to the renderer with an ordinary `run`. So they do not change the protocol version.

| Message | Kind | Content |
|---|---|---|
| `gleam/run` (Gleam on the BEAM) | request | `{ runId, module, plan }` → as for `run`: `{ status, durationMs }` once the top level has finished |

- `module` — the Erlang of the `main` module, which the host of a Gleam · BEAM tab got from the bundled compiler. The runner compiles it with its own OTP (`compile:file`: the preprocessor is needed, since `echo` arrives with macros), loads it and calls `main/0` in the run's main process.
- `plan` — what the module's probes (`iskorka_probe:at(Id)`) mean:
  - `statements: [{ probeId, line }]` — probes on top-level statements; output after a probe belongs to its line;
  - `shown: [{ probeId, line, source }]` — probes whose value becomes an entry (`source` is `auto-log`, `magic-comment` or `logpoint`);
  - `echoes: [{ moduleLine, line }]` — the tab line of each module line with an `echo`;
  - `sourceLines` — the tab line of each module line (indexed by `line − 1`; `null` when there is none), for the line of a Gleam error;
  - `labels` — `{ "tag/size": [{ module, variant, labels }] }`, the record labels of the vendored packages (`labels.json`), of the installed Hex packages and of the tab's types. With them the runner writes the run's values as Gleam values (`BeamRunner.Value.Gleam`).
  - `codePaths` — the `ebin` folders of the installed Hex packages, as the app's native gleam built them. The runner adds them at the end of the VM's code path; its own build of the vendored packages stays first. Another set of packages comes with a fresh VM.
- Everything else is as for `run`: `$/cancelRequest`, superseding by the next run, `run/entries`, `run/error`, and an empty `run/diagnostics` after the response. That empty `run/diagnostics` does not reach the client: the tab's host (`gleam-beam-bridge.ts`) sends the Gleam compiler's diagnostics itself, before the run, and drops the runner's empty one so that it does not erase them. `echo` is written as a labeled `IO.inspect`: `args` is the `as` message, `value` is the term. Errors are named the way `gleam run` names them: `panic`, `todo`, `let assert`, `assert` for Gleam errors, `Erlang error | throw | exit` for the rest. Erlang that did not compile is a `syntax` error named `Erlang compile`.

## Differences from the early draft

| Topic | Draft | v0.1 | Notes |
|---|---|---|---|
| Transport | JSON-RPC with strings and a Content-Length header (stdio) | Objects over MessagePort; the transport is abstracted | stdio framing since 0.4, for engines that run as a separate process (BEAM) |
| `initialize` | `positionEncoding`, `workspaceDir` | Only `protocolVersion`. The working folder is set when the host starts; positions are UTF-16 by default | `positionEncoding` was not added; for Gleam, the glance fork counts spans in UTF-16 on JavaScript |
| `capabilities` | autoRun, perExpressionResults, TLA, webView, richOutput, lazyValues, dependencies, complete, format, lsp | languages, environments, magicComments, logpoints, cancel | Added when a feature needs one: `loopGuard` and `lazyValues` since 0.2 |
| `run` | `version`, `mode` (auto/manual), limits in the request | Only `runId`, `code`, `logpoints`; limits are engine constants | Since 0.2, `loopGuard` from the settings; the entry limits stay constants |
| Results | `run/result` for each expression, with a `range` | `run/entries` in batches; an entry has only `line` | The client does not need `range`; it can be added if expression highlighting needs it |
| Raw output | `run/stream` (stdout/stderr) | None: probes capture the console | No change of shape: stdout and stderr become entries without a line (stderr at level `error`) |
| Values | `{ kind, repr, typeName, size, handle }`, BEAM-style kinds (`nil`, `int`, `atom`, `tuple`, `record`, …) | `ValueNode` without `repr` (the client formats); JS kinds (`undefined` and `null` kept apart, `number` as a string) | `handle` and `value/expand` since 0.2. Since 0.4, `atom`, `tuple`, `bytes`, `ref` and `repr` on `object` (BEAM) |
| Error | `frames` marked `user` | `stack` as a string, plus `line`/`column` | Structured frames only if the client needs a clickable stack |
| Other methods | `value/expand`, `deps/install`, `session/reset`, `complete`, `format`, `deps/search` | `value/expand` since 0.2 | Package installs and formatting work outside the protocol |
| Status in the `run` response | `{ status: 'ok', durationMs }` | `completed / failed / stopped / superseded` | — |

## Versions

| Version | Date | What changed |
|---|---|---|
| 0.1 | 2026-11-23 | First version |
| 0.2 | 2026-11-23 | `run` takes an optional `loopGuard: { timeMs?, iterations? }`; `capabilities.loopGuard`. `handle` on cut-off containers and getters, the `value/expand` method, error code `valueExpired`, `capabilities.lazyValues`. The changes are additive: a 0.1 client does not pass the new fields and does not call the new method |
| 0.3 | 2026-11-24 | Value kind `node` — a DOM node. The change is additive: an engine without a page does not send it. Clarified that in the Browser environment a run finishes with the module body (message shapes did not change) |
| 0.4 | 2026-11-24 | stdio transport with `Content-Length` frames for engines that run as a separate process (BEAM). Value kinds `atom`, `tuple`, `bytes`, `ref`; `repr` on `object`, `byteLength` on `string`, `hint` on `array`; `severity`, `column`, `source` on diagnostics; `magicComments` (and each of its forms) and `cancel` in `capabilities` are optional. A console entry may have a `value` — the term after the printed `args`. `run/diagnostics` may arrive after the response to `run`. A run that ends with its top level is the shared rule for engines that run as a separate process; a failed run may keep its values. The changes are additive: a 0.3 client does not send them, a 0.3 engine does not receive them |
