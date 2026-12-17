defmodule BeamRunner.LogHandlerTest do
  # Events that are not news. Logged by the application controller, outside
  # any run, they would reach the tab as raw stderr.
  use ExUnit.Case, async: true

  import ExUnit.CaptureIO

  alias BeamRunner.LogHandler

  defp application_exit(exited) do
    %{
      level: :notice,
      meta: %{pid: self(), gl: self()},
      msg:
        {:report,
         %{
           label: {:application_controller, :exit},
           report: [application: :inets, exited: exited, type: :temporary]
         }}
    }
  end

  test "should say nothing when an application was stopped on purpose" do
    # The reset before a run stops what the run started; Mix.install stops Hex.
    assert capture_io(:stderr, fn -> LogHandler.log(application_exit(:stopped), %{}) end) == ""
  end

  test "should still report an application that exited on its own" do
    assert capture_io(:stderr, fn -> LogHandler.log(application_exit(:shutdown), %{}) end) =~
             "inets"
  end
end
