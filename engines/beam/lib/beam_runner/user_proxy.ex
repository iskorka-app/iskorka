defmodule BeamRunner.UserProxy do
  @moduledoc """
  Stands in for `user`, the IO server behind standard output of processes
  outside any run: OTP's system processes, applications a run starts, code
  that writes to `:user` by name. Their output goes to the current run's
  collector as entries without a line, not to raw fd 1 without a run id;
  with no run it goes to stderr.

  It also keeps fd 1 clear for the fallback channel (`--protocol-fd 1`,
  Windows): only `:erlang.display` and NIFs still write there, and tab
  code's `:erlang.display` is rewritten (`BeamRunner.Instrument`).
  """

  alias BeamRunner.Run.Collector

  @doc "Replaces `user` and moves every process that writes through it."
  def install do
    old_user = Process.whereis(:user)
    proxy = spawn(&forward/0)

    for pid <- Process.list(),
        Process.info(pid, :group_leader) == {:group_leader, old_user},
        do: Process.group_leader(pid, proxy)

    Process.unregister(:user)
    Process.register(proxy, :user)
    :ok
  end

  defp forward do
    receive do
      {:io_request, _from, _reply_as, _request} = request ->
        send(Collector.current() || Process.whereis(:standard_error), request)

      _other ->
        :ok
    end

    forward()
  end
end
