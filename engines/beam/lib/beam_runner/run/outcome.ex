defmodule BeamRunner.Run.Outcome do
  @moduledoc """
  What a finished run reports: its status, the `run/error` (`RunErrorInfo`)
  and the warnings for `run/diagnostics`.

  - `syntax`: the code did not parse, or did not compile before any of it
    ran (an undefined variable on the top level). Nothing ran.
  - `runtime`: it raised, threw or exited while running. A `CompileError`
    from a `defmodule` body counts here too: the module is compiled while the
    run goes on, after the code above it ran and made entries.
  """

  alias BeamRunner.{Instrument, Position}

  @runner_modules [
    :elixir_compiler,
    :elixir_dispatch,
    :elixir_module,
    :elixir_lexical,
    Code,
    Module.ParallelChecker
  ]

  @doc "The error for a parse failure from `BeamRunner.Instrument.instrument/1`."
  def syntax_error(%{line: line, column: column, message: message}),
    do: %{kind: "syntax", name: "SyntaxError", message: message, line: line, column: column}

  @doc """
  The error for what the run's main process caught, or nil if it completed.
  `started?` says whether tab code began to run; `diagnostics` are the
  compiler's, for the position of a compile error.
  """
  def error(:ok, _started?, _diagnostics, _code), do: nil

  def error({:error, %CompileError{} = error, _stack}, started?, diagnostics, code) do
    first = Enum.find(diagnostics, &(&1.severity == :error))
    {line, column} = position(first, code)

    %{
      kind: if(started?, do: "runtime", else: "syntax"),
      name: "CompileError",
      message: (first && first.message) || Exception.message(error)
    }
    |> put_position(line, column)
  end

  def error({:error, %SystemLimitError{} = exception, stack}, _started?, _diagnostics, _code) do
    message = "#{Exception.message(exception)}: #{BeamRunner.Limits.system_limit_hint()}"
    runtime("SystemLimitError", message, stack)
  end

  def error({:error, exception, stack}, _started?, _diagnostics, _code) do
    runtime(inspect(exception.__struct__), Exception.message(exception), stack)
  end

  def error({:throw, value, stack}, _started?, _diagnostics, _code),
    do: runtime("throw", inspect(value), stack)

  def error({:exit, reason, stack}, _started?, _diagnostics, _code),
    do: runtime("exit", Exception.format_exit(reason), stack)

  defp runtime(name, message, stack) do
    tab_stack = Enum.take_while(stack, fn {module, _, _, _} -> module not in @runner_modules end)

    line =
      Enum.find_value(tab_stack, fn {_, _, _, location} ->
        if tab_file?(location), do: location[:line]
      end)

    %{
      kind: "runtime",
      name: name,
      message: message,
      stack: Exception.format_stacktrace(tab_stack)
    }
    |> put_position(line, nil)
  end

  defp tab_file?(location),
    do: Path.basename(to_string(location[:file])) == Instrument.file_name()

  defp position(nil, _code), do: {nil, nil}

  defp position(%{position: {line, column}}, code),
    do: {line, Position.utf16_column(code, line, column)}

  defp position(%{position: line}, _code) when is_integer(line), do: {line, nil}

  defp put_position(error, nil, _column), do: error
  defp put_position(error, line, nil), do: Map.put(error, :line, line)
  defp put_position(error, line, column), do: Map.merge(error, %{line: line, column: column})

  @doc """
  Warnings for `run/diagnostics` from the run's compile and the check
  compile: on tab lines, without repeats and without warnings that are noise
  in a scratchpad or come from the instrumentation itself.

  - An unused top-level variable is dropped: a variable bound on the top level
    is there to be looked at (auto-log, logpoint), not a forgotten one. Unused
    variables inside functions stay.
  - "X.f/0 is undefined (module X is not available …)" is dropped for a
    module the snippet defines: the check compile can run before the run
    defined it, if the run failed early.
  - Anything that names the runner's own modules is the instrumentation's.
  """
  def diagnostics(diagnostics, info, code) do
    for %{severity: :warning, message: message} = diagnostic <- diagnostics,
        line = line_of(diagnostic.position),
        tab_diagnostic?(diagnostic),
        not noise?(message, info),
        uniq: true,
        do: compiler_diagnostic(line, String.trim(message), diagnostic.position, code)
  end

  # Protocol 0.4: the compiler's warnings say so, with the column where Elixir gives one.
  defp compiler_diagnostic(line, message, position, code) do
    diagnostic = %{line: line, message: message, severity: "warning", source: "compiler"}

    case position do
      {^line, column} when is_integer(column) and column > 0 ->
        Map.put(diagnostic, :column, Position.utf16_column(code, line, column))

      _ ->
        diagnostic
    end
  end

  defp line_of({line, _column}), do: line
  defp line_of(line) when is_integer(line) and line > 0, do: line
  defp line_of(_), do: nil

  defp tab_diagnostic?(%{file: file}) when is_binary(file),
    do: Path.basename(file) == Instrument.file_name()

  defp tab_diagnostic?(_), do: true

  defp noise?(message, %{modules: modules, top_level_variables: variables}) do
    String.contains?(message, ["BeamRunner.", "beam_runner_dollar"]) or
      unused_top_level?(message, variables) or
      undefined_own_module?(message, modules)
  end

  defp unused_top_level?(message, variables) do
    case Regex.run(~r/^variable "(\w+)" is unused/, message) do
      [_, name] -> name in variables
      nil -> false
    end
  end

  defp undefined_own_module?(message, modules) do
    case Regex.run(~r/is undefined \(module ([\w.]+) is not available/, message) do
      [_, name] -> name in modules
      nil -> false
    end
  end
end
