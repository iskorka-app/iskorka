defmodule BeamRunner.LogHandler do
  @moduledoc """
  The runner's only `:logger` handler (`BeamRunner.CLI` removes the default
  one, which would write to `user`).

  An event logged by a process of the current run becomes a `console` entry
  of that run, with the event's level. `:logger` calls a handler in the
  logging process, so the line comes from there: the event's own line when
  it comes from tab code (Logger adds `file` and `line` inside functions),
  else the output tag of a Logger call on the top level of tab code
  (`BeamRunner.Probe.with_line/2`), else none — a library's log or a crash
  report of a run process. Events of other processes (the runner's own) are
  written to stderr as raw output.

  An application stopped on purpose is not news and is dropped: the reset
  before a run stops what the previous run started, and `Mix.install` stops
  Hex once it is done.
  """

  alias BeamRunner.{Instrument, Probe, Value}
  alias BeamRunner.Run.Collector

  @levels %{
    emergency: "error",
    alert: "error",
    critical: "error",
    error: "error",
    warning: "warn",
    notice: "info",
    info: "info",
    debug: "debug"
  }

  @formatter %{template: [:msg], single_line: false}

  def install do
    :ok = :logger.add_handler(:beam_runner, __MODULE__, %{})
    _ = :logger.remove_handler(:default)
    :ok
  end

  # :logger calls this; a handler that raises is removed, so nothing may raise.
  def log(
        %{msg: {:report, %{label: {:application_controller, :exit}, report: report}}} = event,
        config
      ) do
    if not (is_list(report) and List.keyfind(report, :exited, 0) == {:exited, :stopped}),
      do: write(event, config)
  end

  def log(event, config), do: write(event, config)

  defp write(%{level: level, meta: meta} = event, _config) do
    text = event |> :logger_formatter.format(@formatter) |> IO.chardata_to_string()
    collector = Collector.current()

    if collector != nil and meta[:gl] == collector do
      entry = %{
        line: line(meta),
        source: "console",
        level: @levels[level],
        args: [Value.preview(text)]
      }

      send(collector, {:beam_runner_entry, entry})
    else
      IO.write(:standard_error, ["[", Atom.to_string(level), "] ", text, "\n"])
    end
  rescue
    error ->
      IO.write(:standard_error, [
        "beam runner: log handler failed: ",
        Exception.message(error),
        "\n"
      ])
  end

  defp line(meta) do
    file = meta[:file]

    if file && Path.basename(to_string(file)) == Instrument.file_name(),
      do: meta[:line],
      else: Probe.output_line()
  end
end
