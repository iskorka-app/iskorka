# Gleam tabs

A Gleam tab compiles your code with the Gleam compiler the app carries (1.18.1, with gleam_stdlib 1.2.0) and runs it, on JavaScript or on the BEAM. On JavaScript nothing needs installing; the BEAM needs Elixir, as Elixir tabs do. Values show next to their lines in Gleam's own notation.

## Starting

- **A new tab:** open "where it runs" at the right of the title bar and pick **Gleam → JavaScript** or **Gleam → BEAM**.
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

## Errors and warnings

The compiler's errors and warnings are underlined on your lines. The text under an error is the compiler's own. Two warnings are left out because the script makes them so:

- **"Unused variable"** for a variable a top-level `let` binds. You bound it to look at it.
- **"Unused result value"** on a top-level line. The tab shows that value.

All other warnings show, unused variables inside functions included.

A `panic`, `todo`, `let assert` or `assert` fails on its own line, with Gleam's message:

- `let assert` adds the value it got;
- an `assert` on a comparison adds both sides.

**Stop** ends code that never finishes, such as endless recursion. The next edit runs again.

## Limits

- **A script's `let`s live inside the generated `main`.** A function of the tab cannot see them: `let x = 1` followed by `fn f() { x }` is an "Unknown variable" error. The tab says so under the error. Pass the value as an argument.
- **A private `fn main` in a script** clashes with the generated one: "Duplicate definition". Make it `pub fn main` to run the tab as a module, or rename it.
- **Output with no line of its own** goes to the line of the last top-level statement that started. The output of a top-level `use` or `assert` line shows on the statement before it.
- **Only gleam_stdlib is available**, and on the BEAM gleam_erlang and gleam_otp too. There are no other Hex packages yet.
- **Format Document does nothing** in a Gleam tab: the compiler the app carries has no formatter.

## On JavaScript and on the BEAM

Gleam compiles to JavaScript and to Erlang, and a Gleam tab runs on either: pick **Gleam → JavaScript** or **Gleam → BEAM** in "where it runs". Switching runs the same code again on the other target. Some code gives different results on the two:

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
