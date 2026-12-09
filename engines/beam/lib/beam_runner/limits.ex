defmodule BeamRunner.Limits do
  @moduledoc """
  Limits that keep a run from taking the runner down.

  - **Heap per process**: 2 GiB by default (`BEAM_RUNNER_MAX_HEAP_MIB`). A
    process that outgrows it is killed by the VM, and the logger reports it;
    without the limit a runaway list would take the whole VM, and the host
    would see the runner die.
  - **Process and port tables** are smaller than the VM's defaults
    (`BeamRunner.Launch`). A run that hits them gets an error that says so,
    not just "a system limit has been reached".
  """

  @default_max_heap_mib 2048

  def max_heap_mib do
    case Integer.parse(System.get_env("BEAM_RUNNER_MAX_HEAP_MIB", "")) do
      {mib, ""} when mib > 0 -> mib
      _ -> @default_max_heap_mib
    end
  end

  @doc "Sets the heap limit for every process spawned from now on."
  def install do
    words = div(max_heap_mib() * 1024 * 1024, :erlang.system_info(:wordsize))
    :erlang.system_flag(:max_heap_size, %{size: words, kill: true, error_logger: true})
    :ok
  end

  @doc "What to add to a SystemLimitError message."
  def system_limit_hint do
    "a run may have at most #{:erlang.system_info(:process_limit)} processes " <>
      "and #{:erlang.system_info(:port_limit)} ports at a time"
  end
end
