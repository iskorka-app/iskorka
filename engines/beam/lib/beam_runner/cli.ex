defmodule BeamRunner.CLI do
  @moduledoc """
  Entry point of the runner VM: `erl -noinput … -s Elixir.BeamRunner.CLI main
  -extra --protocol-fd 3` (see `BeamRunner.Launch`).

  Requests come on stdin. Responses go to the protocol fd: 3 by default, so
  stdout and stderr stay raw output that nothing in the VM can corrupt the
  protocol through (`:erlang.display` writes straight to fd 1). `--protocol-fd 1`
  is the fallback for hosts that cannot hand over fd 3 (Windows);
  there `BeamRunner.UserProxy` keeps `user` off fd 1, and only
  `:erlang.display` from outside tab code and NIFs can still break the
  channel.

  Output of runs goes to the run: `dbg` through
  `BeamRunner.Probe.dbg_callback/3`, logs through `BeamRunner.LogHandler`,
  `user` through `BeamRunner.UserProxy`.

  The VM halts when the connection ends: normally on stdin EOF (the host is
  gone, so no orphan VM is left), with status 1 if it crashed.
  """

  alias BeamRunner.{Connection, LogHandler, Runs, Trace, UserProxy}

  def main do
    {opts, _, _} =
      OptionParser.parse(:init.get_plain_arguments() |> Enum.map(&to_string/1),
        strict: [protocol_fd: :integer]
      )

    out_fd = Keyword.get(opts, :protocol_fd, 3)

    {:ok, _} = Application.ensure_all_started(:elixir)
    {:ok, _} = Application.ensure_all_started(:logger)
    Trace.stage("main", %{protocol_fd: out_fd, os: inspect(:os.type())})
    Application.put_env(:elixir, :dbg_callback, {BeamRunner.Probe, :dbg_callback, []})
    :ok = BeamRunner.Limits.install()

    # Runs first: its warm-up starts now, while the host is still sending
    # `initialize`; it also owns the table of the current run.
    {:ok, _runs} = Runs.start()
    :ok = LogHandler.install()
    :ok = UserProxy.install()
    {:ok, connection} = Connection.start(in_fd: 0, out_fd: out_fd)
    spawn(fn -> halt_with(connection) end)
    :ok
  end

  defp halt_with(connection) do
    ref = Process.monitor(connection)

    receive do
      {:DOWN, ^ref, :process, _, :normal} ->
        System.halt(0)

      {:DOWN, ^ref, :process, _, reason} ->
        IO.puts(:stderr, "beam runner: connection crashed: #{inspect(reason)}")
        System.halt(1)
    end
  end
end
