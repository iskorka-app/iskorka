defmodule BeamRunner.Trace do
  @moduledoc """
  Start-up and channel stages on stderr, when the host sets
  `BEAM_RUNNER_TRACE=1`. For a runner that stays silent where it should
  answer (first seen on Windows): the last stage printed says how
  far it got. Goes through `standard_error`, past Logger and group leaders.
  """

  # Read at run time: the module is compiled once, the variable is set per launch.
  def enabled?, do: System.get_env("BEAM_RUNNER_TRACE") == "1"

  def stage(name, data \\ %{}) do
    if enabled?() do
      line =
        JSON.encode!(Map.merge(%{ts: DateTime.to_iso8601(DateTime.utc_now()), stage: name}, data))

      IO.write(:standard_error, ["[beam_runner] ", line, "\n"])
    end

    :ok
  end
end
