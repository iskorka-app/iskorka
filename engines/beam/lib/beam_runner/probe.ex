defmodule BeamRunner.Probe do
  @moduledoc """
  The runtime side of the instrumented code.

  Entries go to the group leader of the calling process: every process of a
  run inherits the run's group leader (`BeamRunner.Run.Collector`), so a
  spawned process reports to the same run. A value is turned into its
  preview here, in the process that made it: the preview is small, the term
  may be large.

  Output calls of tab code run with an output tag in the process dictionary:
  `{line, level}`. The collector reads it from the writer when an IO request
  comes, and `BeamRunner.LogHandler` reads it in the logging process itself
  (a tag, not the stack: the stack loses tail calls and captures).
  """

  alias BeamRunner.Value
  alias BeamRunner.Run.{Collector, Values}

  @started_key :beam_runner_started
  @output_key :beam_runner_output

  @doc "Called first by every instrumented snippet: tab code has started to run."
  def started, do: Process.put(@started_key, true)

  @doc "Whether the calling process has started to run tab code."
  def started?, do: Process.get(@started_key, false)

  def output_key, do: @output_key

  @doc "The line of the output call the calling process is in, if any."
  def output_line do
    case Process.get(@output_key) do
      {line, _level} -> line
      nil -> nil
    end
  end

  def auto(line, value) do
    entry(%{line: line, source: "auto-log", value: preview(value)})
    value
  end

  @doc "`#?` or a logpoint on `line` (`source` says which): shows the value, returns it."
  def magic(line, source, value) do
    entry(%{line: line, source: source, value: preview(value)})
    value
  end

  @doc """
  `#? expression`: shows `transform.(value)`, `$` being the line's value. If
  the expression raises, the entry shows the error and the run goes on.
  Returns the line's own value either way.
  """
  def magic(line, source, value, transform) do
    shown =
      try do
        preview(transform.(value))
      rescue
        error -> preview(error)
      catch
        kind, reason -> %{kind: "error", name: Atom.to_string(kind), message: inspect(reason)}
      end

    entry(%{line: line, source: source, value: shown})
    value
  end

  @doc """
  Runs an output call of tab code on `line`. Standard output keeps its
  device and gets level `log`. Standard error goes to the run's group leader
  instead, with level `error`, so it becomes an entry too. Any other device
  (a file) is written as is.
  """
  def io(line, device, call) when device in [:stdio, :standard_io],
    do: with_output({line, "log"}, fn -> call.(device) end)

  def io(line, device, call) when device in [:stderr, :standard_error],
    do: with_output({line, "error"}, fn -> call.(Process.group_leader()) end)

  def io(_line, device, call), do: call.(device)

  @doc """
  `IO.inspect` in tab code: the value as a tree, not as text, in the entry's
  `value`; its label, printed text, in `args`. Returns the value.
  """
  def inspect(line, device, item, opts)
      when device in [:stdio, :standard_io, :stderr, :standard_error] do
    level = if device in [:stderr, :standard_error], do: "error", else: "log"
    label = if is_list(opts), do: opts[:label]
    shown = %{line: line, source: "console", level: level, value: preview(item)}
    entry(if label, do: Map.put(shown, :args, [Value.preview("#{label}:")]), else: shown)
    item
  end

  def inspect(_line, device, item, opts), do: IO.inspect(device, item, opts)

  @doc """
  Gleam's `echo` on `line`: the value as a tree, its message, if any, in
  `args`, as the Gleam tab on JavaScript shows it. Returns the value.
  """
  def labelled(line, label, value) do
    shown = %{line: line, source: "console", level: "log", value: preview(value)}
    entry(if label, do: Map.put(shown, :args, [Value.preview(label)]), else: shown)
    value
  end

  @doc "`:erlang.display/1` in tab code: an entry instead of a raw write to fd 1."
  def display(line, term) do
    entry(%{line: line, source: "console", level: "log", value: preview(term)})
    true
  end

  @doc "A Logger call of tab code: the log handler takes the line from here."
  def with_line(line, call), do: with_output({line, nil}, call)

  @doc """
  `:dbg_callback` of Elixir (set by `BeamRunner.CLI`): `dbg(x)` in tab code
  shows the code and its value as a tree, at level `debug`. A piped `dbg`
  shows each step, as Elixir lists them, on the step's own line. `dbg`
  elsewhere keeps Elixir's own behaviour.
  """
  def dbg_callback(code, options, %Macro.Env{} = env) do
    cond do
      Path.basename(to_string(env.file)) != BeamRunner.Instrument.file_name() ->
        Macro.dbg(code, options, env)

      match?({:|>, _, _}, code) ->
        dbg_steps(code, env.line)

      true ->
        text = Macro.to_string(code)
        quote(do: BeamRunner.Probe.dbg(unquote(env.line), unquote(text), unquote(code)))
    end
  end

  # A pipe that starts with a literal does not show it: its value is the code
  # itself, and with no line of its own it would push the next step's value
  # behind "+1".
  defp dbg_steps(code, dbg_line) do
    [{first, 0} | rest] = Macro.unpipe(code)
    value = Macro.var(:dbg_value, __MODULE__)

    first_step =
      case first do
        {_, meta, _} when is_list(meta) ->
          quote do
            unquote(value) =
              BeamRunner.Probe.dbg(
                unquote(step_line(first, dbg_line)),
                unquote(Macro.to_string(first)),
                unquote(first)
              )
          end

        literal ->
          quote(do: unquote(value) = unquote(literal))
      end

    steps =
      for {call, position} <- rest do
        quote do
          unquote(value) =
            BeamRunner.Probe.dbg(
              unquote(step_line(call, dbg_line)),
              unquote("|> " <> Macro.to_string(call)),
              unquote(Macro.pipe(value, call, position))
            )
        end
      end

    {:__block__, [], [first_step | steps] ++ [value]}
  end

  defp step_line({_, meta, _}, fallback) when is_list(meta),
    do: Keyword.get(meta, :line, fallback)

  defp step_line(_literal, fallback), do: fallback

  def dbg(line, text, value) do
    entry(%{
      line: line,
      source: "console",
      level: "debug",
      # Written as Elixir's dbg writes it: `x * 21 #=> 42`.
      args: [Value.preview(text <> " #=>")],
      value: preview(value)
    })

    value
  end

  defp with_output(tag, call) do
    previous = Process.put(@output_key, tag)

    try do
      call.()
    after
      if previous, do: Process.put(@output_key, previous), else: Process.delete(@output_key)
    end
  end

  defp entry(entry), do: send(Process.group_leader(), {:beam_runner_entry, entry})

  # A preview must never take the run down with it.
  # With handles kept in the run's table, so `value/expand` can open what the
  # preview cut.
  defp preview(value) do
    Values.preview(value, Collector.values_table(Process.group_leader()))
  rescue
    _ -> %{kind: "opaque", typeName: "Unknown"}
  end
end
