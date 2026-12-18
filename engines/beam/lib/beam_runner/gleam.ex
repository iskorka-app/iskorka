defmodule BeamRunner.Gleam do
  @moduledoc """
  Runs a Gleam tab compiled to Erlang (Gleam on the BEAM).

  The host compiles the tab with the app's Gleam compiler and sends the
  module's Erlang source with a plan of its probes. Here the source is
  compiled with the VM's own `compile` (the preprocessor is needed: Gleam's
  `echo` comes with macros), loaded as module `main`, and `main/0` runs in
  the run's main process, so output, processes, Stop and values work as for
  an Elixir tab. Gleam's libraries (stdlib, gleam_erlang, gleam_otp) are
  part of the runner's build and stay loaded.

  The plan, from `run-plan.ts`'s Erlang counterpart:
    * `statements` — probes on top-level statements: once one starts,
      output belongs to its line;
    * `shown` — probes whose value is an entry, with the line and source;
    * `echoes` — the tab line of each module line with an `echo`;
    * `sourceLines` — the tab line of each module line, for Gleam errors;
    * `labels` — record labels by `tag/size`, for values;
    * `codePaths` — the `ebin` folders of the installed Hex packages, which
      go at the end of the code path: the runner's own build of the
      vendored libraries stays first.

  The run's values are written as Gleam values (`BeamRunner.Value.Gleam`):
  its values table says so.
  """

  alias BeamRunner.Probe
  alias BeamRunner.Run.{Collector, Values}

  @module :main
  @plan_key :iskorka_gleam_plan
  # What a Gleam error says it is (prelude `makeError`, Erlang `erlang:error`), as the error's name.
  @error_names %{panic: "panic", todo: "todo", let_assert: "let assert", assert: "assert"}

  @doc "The run's plan, for the probe module; set once per run, before `main/0`."
  def plan,
    do:
      :persistent_term.get(@plan_key, %{
        statements: %{},
        shown: %{},
        echoes: %{},
        source_lines: {},
        labels: %{}
      })

  @doc """
  Turns the plan's JSON (string keys) into lookups: statements and shown
  probes by id, echoes by module line, source lines as a tuple, record
  labels by tag and size (`BeamRunner.Value.Gleam.labels/1`).
  """
  def parse_plan(plan) do
    %{
      statements: Map.new(List.wrap(plan["statements"]), &{&1["probeId"], &1["line"]}),
      shown: Map.new(List.wrap(plan["shown"]), &{&1["probeId"], {&1["line"], &1["source"]}}),
      echoes: Map.new(List.wrap(plan["echoes"]), &{&1["moduleLine"], &1["line"]}),
      source_lines: List.to_tuple(List.wrap(plan["sourceLines"])),
      labels: BeamRunner.Value.Gleam.labels(plan["labels"])
    }
  end

  @doc """
  Compiles, loads and runs the module. `{outcome, diagnostics}` as
  `BeamRunner.Runs` expects them; the compiler's diagnostics are the host's,
  so none come from here.
  """
  def execute(source, plan) do
    started = System.monotonic_time(:microsecond)
    :persistent_term.put(@plan_key, parse_plan(plan))
    add_code_paths(List.wrap(plan["codePaths"]))
    Values.use_notation(Collector.values_table(Process.group_leader()), :gleam)
    purge()

    error =
      case load(source) do
        :ok -> run()
        {:error, message} -> %{kind: "syntax", name: "Erlang compile", message: message}
      end

    outcome = %{
      status: if(error, do: "failed", else: "completed"),
      error: error,
      duration_ms: round((System.monotonic_time(:microsecond) - started) / 1000)
    }

    {outcome, fn -> [] end}
  end

  # A path the code path has already stays where it is. Another set of
  # packages comes with a fresh VM (the host's bridge), so none is taken out.
  defp add_code_paths(paths) do
    :code.add_pathsz(Enum.map(paths, &String.to_charlist/1))
  end

  # The previous run's `main` goes first: its processes were killed with the run.
  defp purge do
    :code.purge(@module)
    :code.delete(@module)
    :code.purge(@module)
  end

  defp load(source) do
    folder =
      Path.join(System.tmp_dir!(), "iskorka-gleam-#{System.unique_integer([:positive])}")

    file = Path.join(folder, "main.erl")
    File.mkdir_p!(folder)

    try do
      File.write!(file, source)

      case :compile.file(String.to_charlist(file), [:binary, :return_errors, :return_warnings]) do
        {:ok, @module, beam, _warnings} ->
          {:module, @module} = :code.load_binary(@module, ~c"main.gleam", beam)
          :ok

        # The compiler's Erlang not compiling is the runner's problem (an OTP older than 27 has no `~"…"`), not the tab's.
        {:error, errors, _warnings} ->
          {:error, "the Erlang of the Gleam module did not compile:\n" <> compile_errors(errors)}
      end
    after
      File.rm_rf(folder)
    end
  end

  defp compile_errors(errors) do
    Enum.map_join(errors, "\n", fn {_file, problems} ->
      Enum.map_join(problems, "\n", fn {location, module, description} ->
        "main.erl:#{location_text(location)}: #{module.format_error(description)}"
      end)
    end)
  end

  defp location_text({line, column}), do: "#{line}:#{column}"
  defp location_text(line), do: to_string(line)

  defp run do
    Probe.started()
    # `apply`: module `main` exists only once a run has loaded it.
    apply(@module, :main, [])
    nil
  catch
    kind, reason -> error(kind, reason)
  end

  # As `gleam run` reports it (`library@@main.erl` of the vendored build):
  # Gleam's own errors by what they are, any other as an Erlang one. A Gleam
  # error of the tab's module knows its line; any other belongs to the
  # top-level statement that ran.
  defp error(:error, %{gleam_error: kind} = reason) do
    %{
      kind: "runtime",
      name: Map.get(@error_names, kind, to_string(kind)),
      message: gleam_message(reason)
    }
    |> put_line(tab_line(reason) || Probe.output_line())
  end

  defp error(kind, reason) do
    %{kind: "runtime", name: "Erlang #{kind}", message: erlang_message(kind, reason)}
    |> put_line(Probe.output_line())
  end

  defp put_line(error, nil), do: error
  defp put_line(error, line), do: Map.put(error, :line, line)

  defp tab_line(%{module: "main", line: module_line}) when is_integer(module_line) do
    lines = plan().source_lines
    if module_line >= 1 and module_line <= tuple_size(lines), do: elem(lines, module_line - 1)
  end

  defp tab_line(_reason), do: nil

  # What a failed `let assert` or `assert` had in hand, as the JavaScript side writes it.
  defp gleam_message(%{gleam_error: :let_assert, message: message, value: value}),
    do: "#{message}\nValue: #{inspect_gleam(value)}"

  defp gleam_message(%{gleam_error: :assert, message: message} = reason) do
    sides =
      for {side, title} <- [left: "Left", right: "Right"],
          operand = Map.get(reason, side),
          is_map(operand) and is_map_key(operand, :value),
          do: "#{title}: #{inspect_gleam(operand.value)}"

    Enum.join([message | sides], "\n")
  end

  defp gleam_message(%{message: message}) when is_binary(message), do: message
  defp gleam_message(reason), do: inspect_gleam(reason)

  defp erlang_message(:error, {:case_clause, value}),
    do: "No pattern matched in an Erlang case expression.\nValue: #{inspect_gleam(value)}"

  defp erlang_message(:error, {:badmatch, value}),
    do: "An Erlang assignment pattern did not match.\nValue: #{inspect_gleam(value)}"

  defp erlang_message(:error, :undef), do: "A function was called but it did not exist."

  defp erlang_message(:error, :function_clause),
    do: "No Erlang function clause matched the arguments it was called with."

  defp erlang_message(kind, reason),
    do: "An error occurred outside of Gleam.\nerlang:#{kind}(#{inspect_gleam(reason)})"

  # As Gleam prints a value; a term it cannot print (none it makes) as Erlang does.
  defp inspect_gleam(value) do
    value |> :gleam_stdlib.inspect() |> IO.iodata_to_binary()
  catch
    _kind, _reason -> inspect(value)
  end
end

defmodule :iskorka_probe do
  @moduledoc """
  The probe a Gleam tab calls (`@external(erlang, "iskorka_probe", "at")`,
  `script-mode.ts`): `at(id)` runs before the probed value and returns the
  function that gets it. A top-level statement's probe sets the output tag,
  so what it prints belongs to its line; a shown probe makes the value an
  entry. `echo/3` stands in for the module's own `echo`.
  """

  alias BeamRunner.{Gleam, Probe}

  def at(id) do
    plan = Gleam.plan()

    case Map.fetch(plan.statements, id) do
      {:ok, line} -> Process.put(Probe.output_key(), {line, "log"})
      :error -> :ok
    end

    case Map.fetch(plan.shown, id) do
      {:ok, {line, source}} -> fn value -> Probe.magic(line, source, value) end
      :error -> fn value -> value end
    end
  end

  def echo(value, message, module_line) do
    line = Map.get(Gleam.plan().echoes, module_line) || Probe.output_line()
    label = if is_binary(message), do: message
    Probe.labelled(line, label, value)
  end
end
