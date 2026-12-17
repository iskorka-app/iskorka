# Elixir tabs

An Elixir tab runs your code on your own Elixir and Erlang/OTP (Elixir 1.18 or newer on OTP 27 or newer), in a VM of its own. Values show next to their lines.

## Packages

`Mix.install` works as in an `.exs` script:

```elixir
Mix.install([{:jason, "~> 1.4"}, {:req, "~> 0.5"}])

Jason.encode!(%{hello: "world"})
```

- **The first install** downloads and compiles the packages, and Hex too if it is not there yet. What Mix prints ("Resolving Hex dependencies…", "Compiling 10 files") shows on the line of `Mix.install`. **Stop** ends it; the next run picks up where it stopped.
- **Editing during an install** does not restart it: the latest code runs once the install is done.
- **Later runs** find the packages installed: no output, and the call takes milliseconds. The packages' applications stay running between runs, as the VM does.
- **Other packages.** Elixir installs packages once per VM. When you change the list or its options, the tab starts a fresh VM and runs the code there. The packages themselves stay cached, so going back to an earlier list does not download it again.
- **Two tabs** with the same packages install them once: the second one waits ("Waiting for another tab to finish installing…").
- **Errors** show on the line of `Mix.install` with Mix's message. What Mix printed before the error, such as which dependency is missing, is on that line too.
- **A broken cache.** `Mix.install(deps, force: true)` installs the packages again.

**Where packages go.** The app keeps its own Mix and Hex folders, so your `~/.mix`, `~/.hex` and the cache of your own scripts are left alone. They are in the app's data folder, under `elixir-packages`:

- macOS: `~/Library/Application Support/Iskorka/elixir-packages`
- Windows: `%APPDATA%\Iskorka\elixir-packages`
- Linux: `~/.config/Iskorka/elixir-packages`

Deleting the folder removes every installed package; the next `Mix.install` installs them again.

**A proxy.** Hex reads `HTTPS_PROXY` and `HTTP_PROXY`. An app opened from the Dock or the Start menu does not see the variables of your shell, so set them in the panel of environment variables (the `(x)` icon in the sidebar). Elixir tabs pick them up at the next run. When hex.pm cannot be reached, the error says so.

**Git and C packages.** A package from Git needs `git`, and a package with C code needs `make` and a C compiler. The VM looks for them on the same `PATH` where the app found Elixir.
