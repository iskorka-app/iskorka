defmodule BeamRunner.Test.OsProcess do
  @moduledoc false
  # The runner VM as an OS process, on Unix (ps, kill) and on Windows
  # (tasklist, taskkill), so the contract tests run on both. Windows also
  # takes the fd 1 channel: its ERTS fails on fd 3.

  def windows?, do: match?({:win32, _}, :os.type())

  @doc "The protocol fd the host uses on this platform."
  def protocol_fd, do: if(windows?(), do: 1, else: 3)

  # On Unix a zombie (exited, not yet reaped by the port's forker) counts as gone.
  def alive?(os_pid) do
    if windows?() do
      {out, _} =
        System.cmd("tasklist", ["/FI", "PID eq #{os_pid}", "/NH", "/FO", "CSV"],
          stderr_to_stdout: true
        )

      String.contains?(out, ~s("#{os_pid}"))
    else
      case System.cmd("ps", ["-o", "stat=", "-p", "#{os_pid}"], stderr_to_stdout: true) do
        {stat, 0} -> not String.starts_with?(String.trim(stat), "Z")
        {_, _} -> false
      end
    end
  end

  def kill(os_pid) do
    if windows?(),
      do: System.cmd("taskkill", ["/F", "/PID", "#{os_pid}"], stderr_to_stdout: true),
      else: System.cmd("kill", ["-9", "#{os_pid}"], stderr_to_stdout: true)

    :ok
  end

  @doc "Resident memory (Windows: working set), MiB."
  def rss_mib(os_pid) do
    if windows?() do
      {out, 0} = System.cmd("tasklist", ["/FI", "PID eq #{os_pid}", "/NH", "/FO", "CSV"])
      [memory | _] = out |> String.trim() |> String.split("\",\"") |> Enum.reverse()
      kib = memory |> String.replace(~r/\D/, "") |> String.to_integer()
      kib / 1024
    else
      {out, 0} = System.cmd("ps", ["-o", "rss=", "-p", "#{os_pid}"])
      String.to_integer(String.trim(out)) / 1024
    end
  end
end
