defmodule BeamRunner.Launch do
  @moduledoc """
  The command line that starts a runner VM: `erl` directly (the `elixir`
  script adds ~55 ms), stdin not read by the shell (`-noinput`), and the VM
  flags: two schedulers and smaller process and port tables take the runner
  from ~77 to ~39 MiB of own memory.

  Used by the tests and printed as JSON for the host-side channel check
  (`test/node/fd3-channel.mjs`). The desktop host will build the same line
  when it integrates the runner.

  **For the host:** use `protocol_fd: 1` on Windows (fd 3 fails there with
  `:ebadf`) and write frame headers with `\n` only there (`BeamRunner.Frame`);
  always drain the runner's stdout and stderr; exit status 3 means "start a
  fresh runner", not a crash, and exit status 4 "send the run that was going
  to a fresh runner" (`BeamRunner.Install`). `test/node/fd3-channel.mjs` is a reference.
  """

  @elixir_apps [:elixir, :logger, :mix, :eex, :ex_unit, :iex]

  @vm_flags ~w(+S 2:2 +SDcpu 1:1 +SDio 1 +A 1 +MBacul 0 +MHacul 0 +P 262144 +Q 16384)

  def vm_flags, do: @vm_flags

  @doc """
  `{executable, args}`. Options: `:protocol_fd` (default 3), `:app_ebin`
  (default: where this application is loaded from), `:vm_flags` (more `erl`
  flags after the defaults; a later flag wins, e.g. `+P 1024`).
  """
  @spec command(keyword) :: {String.t(), [String.t()]}
  def command(opts \\ []) do
    protocol_fd = Keyword.get(opts, :protocol_fd, 3)

    app_ebin =
      Keyword.get_lazy(opts, :app_ebin, fn -> Path.join(:code.lib_dir(:beam_runner), "ebin") end)

    # Elixir's own applications, as the `elixir` command has them: packages
    # from Mix.install count on EEx and ExUnit too.
    code_paths = [
      app_ebin | for(app <- @elixir_apps, do: Path.join(:code.lib_dir(app), "ebin"))
    ]

    args =
      ["-noinput" | @vm_flags] ++
        Keyword.get(opts, :vm_flags, []) ++
        Enum.flat_map(code_paths, &["-pa", &1]) ++
        [
          "-s",
          "Elixir.BeamRunner.CLI",
          "main",
          "-extra",
          "--protocol-fd",
          Integer.to_string(protocol_fd)
        ]

    {System.find_executable("erl") || raise("erl is not on PATH"), args}
  end

  @doc "The command as JSON: `{\"command\": …, \"args\": […]}`."
  def json(opts \\ []) do
    {command, args} = command(opts)
    JSON.encode!(%{command: command, args: args})
  end
end
