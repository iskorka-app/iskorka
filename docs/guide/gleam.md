# Gleam tabs

A Gleam tab compiles your code with the Gleam compiler the app carries (1.18.1, with gleam_stdlib 1.3.2) and runs it, on JavaScript or on the BEAM. On JavaScript nothing needs installing; the BEAM needs Elixir, as Elixir tabs do. Values show next to their lines in Gleam's own notation. Hex packages such as `gleam_json` or `lustre` install from the Packages panel.

## Starting

- **A new tab:** click the button at the right end of the title bar that names where the tab runs (`Node`, `Elixir`, `Gleam · JavaScript`…) and pick **Gleam → JavaScript** or **Gleam → BEAM**.
- **New tabs every time:** Settings → Run → "Run in".
- **A file:** open a `.gleam` file. It runs as Gleam, on the Gleam target you picked last (JavaScript before you pick one), and ⌘S saves it. Its list offers the two Gleam targets only.

## Script or module

**A script** is code without a `pub fn main`. Write statements at the top level, as in a REPL:

```gleam
import gleam/list

pub type User {
  User(name: String, age: Int)
}

let users = [User("Ann", 31), User("Bob", 27)]
users |> list.map(fn(u) { u.name })   // ["Ann", "Bob"]
```

- Imports, types, constants and functions stay module-level, in their order.
- The statements run in order inside a `pub fn main` the app writes for you.

**A module** is code with its own `pub fn main`. It runs as written, and its `main` is called.

## What shows a value

| Line | Shows |
|---|---|
| A top-level expression | its value |
| A `let` | nothing, unless the line ends with `//?` or has a logpoint |
| `io.println(…)`, `io.print(…)` and their `_error` forms | what they printed, not their `Nil` |
| `echo x as "label"` | the label, then the value |
| A `//?` line inside a function | the value on each call |

A top-level expression whose value is `Nil`, such as `list.each(…)`, shows nothing unless Settings → General → Output → **Show undefined** is on, as `undefined` in a JavaScript tab.

Values are written as Gleam writes them:

| Value | Shown as |
|---|---|
| A list | `[1, 2, 3]` |
| A tuple | `#(1, "a")` |
| A record | `User(name: "Ann", age: 31)` |
| A `Result` | `Ok(1)` |
| A `Dict` | `dict.from_list([#("a", 1)])` |
| A `Set` | `set.from_list([1])` |
| A bit array | `<<1, 2>>` |
| `Nil`, `True` | `Nil`, `True` |
| A function | `//fn(a, b) { ... }` |

The two targets write a value the same where only the way they store it differs: a record shows its labels on the BEAM too, and `[72, 105]` is a list there, not a charlist.

Click a list, a record or another value with parts to open it in the inspector.

## Completion and types

The editor knows the code of a Gleam tab, on both targets:

- **Names after a dot:** `list.` lists what the module has, each with its type and docs; `user.` lists the fields of a record.
- **Names in reach:** your variables, functions and types, and those of modules you have not imported yet. Picking `dict.new` also adds `import gleam/dict`; one Undo takes both back.
- **Imports:** `import ` lists the modules of the standard library and of the installed packages, and `import gleam/list.{` what the module has. On JavaScript, `gleam/erlang/…` and `gleam/otp/…` are not offered, as calling them does not compile there.
- **Types:** rest the pointer on a name to see its type and docs, with a link to HexDocs.
- **Calls:** inside the parentheses of a call you see its arguments, the one you are typing marked.

An installed package shows up as soon as it is installed. All this comes from the language server of the `gleam` the app carries: it runs on your computer, needs no Elixir and never uses the network. It works on code that is not finished; while a line elsewhere in the tab cannot be read at all, some names and types may be missing.

The server reads its own copies of the packages, `gleam-editor` and `gleam-editor-beam` in the app's profile, one for each target. Your folders and files are left alone.

## Go to definition

**⌘-click** a name (Ctrl+click on Windows and Linux), press **F12** on it, or pick **Go to Definition** in its context menu.

- **A name of the tab**, such as a function, a type, a field or a variable: the cursor goes to the line that defines it.
- **A name of the standard library or an installed package:** the source of its module opens over your code, at the definition, to be read and not changed. The bar above it names the module, the package and its version. Your code keeps running, and its output stays beside.
- **A module**, in an `import` or before a dot: its source opens at the top.

In a source you can go on in the same way, private functions included, and rest the pointer on a name to see its type. The arrow in the bar goes one step back (⌃-; Alt+Left on Windows and Linux); **Esc** goes straight back to your code, with the cursor where you left it. A click on a line of the output or on another tab closes the source too.

**Peek Definition** (⌥F12; Alt+F12 on Windows, Ctrl+Shift+F10 on Linux) shows the definition under the line instead.

What the language has built in, such as `Int` and `Ok`, has no source to show. As with types, nothing may be found while a line of the tab cannot be read at all.

## Formatting

**Edit → Format Document** (⇧⌥F; Shift+Alt+F on Windows and Linux) formats a Gleam tab with `gleam format`, of the `gleam` the app carries. Settings → Formatting → **Format on save** does it before each save. `gleam format` has no options: those in the settings are Prettier's, for JavaScript and TypeScript tabs.

- **A script** keeps its order: statements and definitions stay where they are.
- **A `//?`** stays at the end of its line. Any other comment at the end of a line moves to the line below, as `gleam format` does in every file.
- **Code with a syntax error** stays as it is, and a line above the editor says why.

## Errors and warnings

The compiler's errors and warnings are underlined on your lines. The text under an error is the compiler's own. Two warnings are left out because the script makes them so:

- **"Unused variable"** for a variable a top-level `let` binds. You bound it to look at it.
- **"Unused result value"** on a top-level line. The tab shows that value.

All other warnings show, unused variables inside functions included.

A `panic`, `todo`, `let assert` or `assert` fails on its own line, with Gleam's message:

- `let assert` adds the value it got;
- an `assert` on a comparison adds both sides.

**Stop** ends code that never finishes, such as endless recursion. The next edit runs again.

## Packages

Open the Packages panel (the box in the activity bar) with a Gleam tab active: it searches Hex for Gleam packages. **Install** adds the newest version; the arrow beside a package lists its versions, and a click on one installs that version or a newer compatible one.

- **Every Gleam tab** can import what is installed, on both targets, from its next run. Installing runs the open Gleam tab again.
- **While it works** the panel names the step: downloading, compiling for JavaScript, compiling for Erlang. Quitting stops it and leaves the packages as they were; a build that quitting cut short is done again on the next launch.
- **The app installs with the official `gleam` it carries**, the same version as its compiler: it picks the versions, downloads them from Hex and compiles them. If it fails, the panel shows its message and nothing changes.
- **gleam_stdlib stays at 1.3.2**, the version the app's compiler comes with, and gleam_erlang and gleam_otp at theirs: `gleam` picks package versions that work with them, and shows its message when none does. When an app update brings newer ones, the installed packages move to them at the next launch; offline they stay as they were and the panel says why.
- **A module you have not installed** is an "Unknown module" error, and the tab guesses the package to install: `gleam/json` from gleam_json, `lustre/element` from lustre.
- **On the BEAM** the packages are compiled for the Erlang of your Elixir, the first time a Gleam tab runs there after an install or after Elixir changed. Packages with Erlang code built by rebar3 (mist, for one) build with the rebar3 that Mix installs for `Mix.install`, kept in the app's own Mix folder; the first such install downloads it from builds.hex.pm.
- **On JavaScript**, a package that brings gleam_erlang along (lustre does) lets `import gleam/erlang/process` compile; calling it is then the "Unsupported target" error.
- **The network:** searching goes through the system's proxy settings. Installing runs `gleam`, which takes a proxy from `HTTPS_PROXY` (and `HTTP_PROXY`, `NO_PROXY`): set it in the Environment variables panel. Once installed, packages need no network, after a restart too.

The packages live in the app's profile, in `gleam-packages`: a Gleam project whose `gleam.toml` lists what you installed.

## Limits

- **A script's `let`s live inside the generated `main`.** A function of the tab cannot see them: `let x = 1` followed by `fn f() { x }` is an "Unknown variable" error. The tab says so under the error. Pass the value as an argument.
- **A private `fn main` in a script** clashes with the generated one: "Duplicate definition". Make it `pub fn main` to run the tab as a module, or rename it.
- **Output with no line of its own** goes to the line of the last top-level statement that started. The output of a top-level `use` or `assert` line shows on the statement before it.

## On JavaScript and on the BEAM

Gleam compiles to JavaScript and to Erlang, and a Gleam tab runs on either: pick **Gleam → JavaScript** or **Gleam → BEAM** with the button at the right end of the title bar. Switching runs the same code again on the other target. Some code gives different results on the two:

| | JavaScript | BEAM |
|---|---|---|
| Needs | nothing | Elixir installed (Settings → Elixir), as for Elixir tabs |
| First value | at once | the first BEAM tab waits for the Elixir runner to build, once per Elixir version; each tab then starts its own VM |
| `Int` | a JavaScript number: exact up to 2⁵³, larger values lose precision | any size |
| `1.0` | prints as `1`, as Gleam itself prints it on JavaScript | prints as `1.0` |
| A `BitArray` of valid UTF-8 | `<<65, 66>>` | `"AB"`: on the BEAM a `String` and a `BitArray` are both binaries, and Gleam's own `echo` cannot tell them apart either |
| Processes | none | `gleam/erlang/process` and `gleam/otp`: see below |
| `@external` | needs a JavaScript implementation | needs an Erlang implementation |

Code with an external of the other target only is an "Unsupported target" error. The tab says which target to switch to. So does an `import gleam/erlang/…` or `gleam/otp/…` on JavaScript.

**Processes on the BEAM** live as in an Elixir tab:

- A process the code starts keeps running after the top level is done, until the next run. Its output still shows.
- **Stop** ends the run and every process it started.
- What a process prints has no line of its own: it shows below the lines, under "Output without a line", with the tab's other output that has none.
- Code that does not compile never reaches the VM, so the previous run's processes live on until code that compiles runs.
