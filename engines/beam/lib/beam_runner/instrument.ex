defmodule BeamRunner.Instrument do
  @moduledoc """
  Turns tab code into the code a run compiles.

  - Each auto-logged top-level expression is wrapped in `BeamRunner.Probe.auto/2`
    with its last line: `end_of_expression`, or the deepest line inside it
    for the snippet's last expression. Literals carry no metadata, so the code
    is parsed a second time with every literal wrapped in a block that holds
    its line; that copy gives lines only, the plain AST is what is compiled
    (macros like `import …, only:` expect plain literals).
  - Not auto-logged: matches (`x = …`, like `const` in JS), `defmodule`,
    `alias`, `import`, `require`, `use`, and top-level output calls
    (`IO.puts(…)`, `x |> IO.inspect()`): their output is the entry already.
    `Mix.install(…)` neither: it is setup, like `import`, and what Mix
    prints is its entry.
  - `Mix.install(…)` becomes `BeamRunner.Install.install(line, …)`.
  - A call to `BeamRunner.Probe.started/0` goes first, so an error can tell
    whether any tab code ran.
  - Generated calls carry the line of the code they wrap, so stack frames
    keep tab lines.
  """

  alias BeamRunner.{Install, Magic, Position, Probe}

  @file_name "tab.exs"
  @no_autolog [:=, :defmodule, :alias, :import, :require, :use, :defprotocol, :defimpl]

  # Output calls of tab code get their line. For each arity: the
  # position of the device argument, or nil when the call writes to standard
  # output.
  @io_calls %{
    {[:IO], :puts} => %{1 => nil, 2 => 0},
    {[:IO], :write} => %{1 => nil, 2 => 0},
    {[:IO], :binwrite} => %{1 => nil, 2 => 0},
    {[:IO], :inspect} => %{1 => nil, 2 => nil, 3 => 0},
    {:io, :format} => %{1 => nil, 2 => nil, 3 => 0},
    {:io, :fwrite} => %{1 => nil, 2 => nil, 3 => 0},
    {:io, :put_chars} => %{1 => nil, 2 => 0},
    {:io, :nl} => %{0 => nil, 1 => 0}
  }
  @logger_calls [
    :debug,
    :info,
    :notice,
    :warning,
    :warn,
    :error,
    :critical,
    :alert,
    :emergency,
    :log
  ]

  def file_name, do: @file_name

  @type info :: %{
          modules: [String.t()],
          top_level_variables: [String.t()],
          diagnostics: [%{line: pos_integer, message: String.t()}]
        }
  @type syntax_error :: %{line: pos_integer, column: non_neg_integer, message: String.t()}

  @doc """
  The code a run compiles, with `#?` comments and the `logpoints` lines
  shown (`BeamRunner.Magic`). `info.diagnostics` are the
  instrumentation's own: lines with nothing to show, `#? expression`s that
  do not parse.
  """
  @spec instrument(String.t(), [pos_integer]) :: {:ok, Macro.t(), info} | {:error, syntax_error}
  def instrument(code, logpoints \\ []) do
    with {:ok, ast} <- parse(code, []),
         {:ok, located, comments} <- parse_with_comments(code) do
      {specs, magic_diagnostics} = Magic.lines(comments, logpoints)

      {exprs, shown_lines} =
        Enum.zip(top_level(ast), top_level(located))
        |> Enum.map_reduce(MapSet.new(), fn {expr, located}, shown ->
          {expr, root_shown?, lines} = Magic.instrument(expr, located, specs)
          {instrument_top(expr, located, root_shown?), MapSet.union(shown, lines)}
        end)

      started = quote(line: 1, do: unquote(Probe).started())

      diagnostics =
        Enum.sort_by(magic_diagnostics ++ Magic.unshown(specs, shown_lines), & &1.line)

      {:ok, {:__block__, [], [started | exprs]}, Map.put(info(ast), :diagnostics, diagnostics)}
    else
      {:error, {meta, message, token}} ->
        line = meta[:line] || 1

        {:error,
         %{
           line: line,
           column: Position.utf16_column(code, line, meta[:column] || 1),
           message: error_message(message, token)
         }}
    end
  end

  defp parse(code, opts),
    do:
      Code.string_to_quoted(code, [columns: true, token_metadata: true, file: @file_name] ++ opts)

  # The second parse: every literal wrapped with its line, and the comments.
  defp parse_with_comments(code) do
    Code.string_to_quoted_with_comments(code,
      columns: true,
      token_metadata: true,
      file: @file_name,
      literal_encoder: &{:ok, {:__block__, &2, [&1]}}
    )
  end

  defp error_message({prefix, suffix}, token), do: "#{prefix}#{token}#{suffix}"
  defp error_message(message, token), do: "#{message}#{token}"

  # The parser's block of several expressions has no line; the literal
  # encoder's block around a single literal (`1` as the whole snippet) does.
  defp top_level({:__block__, meta, exprs}) when is_list(exprs) do
    if Keyword.has_key?(meta, :line), do: [{:__block__, meta, exprs}], else: exprs
  end

  defp top_level(expr), do: [expr]

  # A top-level expression a `#?` or logpoint shows is not auto-logged too:
  # the magic comment wins, it may carry an expression.
  defp instrument_top(expr, located, shown?) do
    tagged = tag_output(expr)

    if not shown? and autolog?(expr) do
      line = last_line(located)
      quote(line: line, do: unquote(Probe).auto(unquote(line), unquote(tagged)))
    else
      tagged
    end
  end

  defp autolog?({form, _, _}) when form in @no_autolog, do: false
  defp autolog?(expr), do: not output_call?(expr)

  # A top-level output call is not auto-logged: its output is the entry.
  defp output_call?({:|>, _, [lhs, {call, meta, args}]}) when is_list(args),
    do: output_call?({call, meta, [lhs | args]})

  defp output_call?({{:., _, [target, fun]}, meta, args}) when is_list(args),
    do: tagged_call?(target, fun, length(args), meta)

  defp output_call?({:dbg, _, args}) when is_list(args), do: true
  defp output_call?(_), do: false

  # IO.puts(…) → Probe.io(line, device, fn device -> IO.puts(device, …) end);
  # x |> IO.puts() → the same with x as the first argument; &IO.puts/1 → a fn
  # that does the same, so Enum.each(list, &IO.puts/1) keeps its line.
  # IO.inspect → Probe.inspect (a value tree, not text); Logger.* → its line
  # for the log handler; :erlang.display → Probe.display (it writes straight
  # to fd 1, which is the channel on Windows).
  defp tag_output(ast), do: Macro.prewalk(ast, &tag_node/1)

  defp tag_node({:|>, _, [lhs, {{:., _, [target, fun]}, meta, args}]} = node)
       when is_list(args) do
    if tagged_call?(target, fun, length(args) + 1, meta),
      do: tag_call(target, fun, [lhs | args], meta),
      else: node
  end

  defp tag_node({{:., _, [target, fun]}, meta, args} = node) when is_list(args) do
    if tagged_call?(target, fun, length(args), meta),
      do: tag_call(target, fun, args, meta),
      else: node
  end

  defp tag_node({:&, meta, [{:/, _, [{{:., _, [target, fun]}, _, []}, arity]}]} = node)
       when is_integer(arity) do
    if tagged_call?(target, fun, arity, meta) do
      args = Macro.generate_arguments(arity, __MODULE__)
      body = tag_call(target, fun, args, meta)
      quote(line: meta[:line], do: fn unquote_splicing(args) -> unquote(body) end)
    else
      node
    end
  end

  defp tag_node(node), do: node

  defp tagged_call?(target, fun, arity, meta) do
    cond do
      meta[:beam_runner_tagged] -> false
      target == :erlang -> fun == :display and arity == 1
      mix_install?(target, fun) -> arity in [1, 2]
      logger?(target) -> fun in @logger_calls
      true -> Map.has_key?(Map.get(@io_calls, {alias_parts(target), fun}, %{}), arity)
    end
  end

  defp logger?(target), do: alias_parts(target) == [:Logger]

  defp mix_install?(target, fun), do: alias_parts(target) == [:Mix] and fun == :install

  defp tag_call(target, fun, args, meta) do
    line = meta[:line]
    meta = Keyword.put(meta, :beam_runner_tagged, true)

    cond do
      target == :erlang ->
        quote(line: line, do: unquote(Probe).display(unquote(line), unquote(hd(args))))

      alias_parts(target) == [:IO] and fun == :inspect ->
        {device, item, opts} = inspect_args(args)

        quote(
          line: line,
          do: unquote(Probe).inspect(unquote(line), unquote(device), unquote(item), unquote(opts))
        )

      mix_install?(target, fun) ->
        quote(line: line, do: unquote(Install).install(unquote(line), unquote_splicing(args)))

      logger?(target) ->
        call = {{:., meta, [target, fun]}, meta, args}
        quote(line: line, do: unquote(Probe).with_line(unquote(line), fn -> unquote(call) end))

      true ->
        io_call(target, fun, args, meta, line)
    end
  end

  defp inspect_args([item]), do: {:stdio, item, []}
  defp inspect_args([item, opts]), do: {:stdio, item, opts}
  defp inspect_args([device, item, opts]), do: {device, item, opts}

  defp io_call(target, fun, args, meta, line) do
    {device, device_var, call_args} =
      case @io_calls[{alias_parts(target), fun}][length(args)] do
        nil ->
          {:stdio, Macro.var(:_device, __MODULE__), args}

        0 ->
          device_var = Macro.var(:device, __MODULE__)
          {hd(args), device_var, [device_var | tl(args)]}
      end

    call = {{:., meta, [target, fun]}, meta, call_args}

    quote line: line do
      unquote(Probe).io(unquote(line), unquote(device), fn unquote(device_var) ->
        unquote(call)
      end)
    end
  end

  defp alias_parts({:__aliases__, _, parts}), do: parts
  defp alias_parts(atom) when is_atom(atom), do: atom
  defp alias_parts(_), do: nil

  # Last line of a top-level expression of the located AST.
  defp last_line({_, meta, _} = expr) when is_list(meta) do
    case meta[:end_of_expression] do
      nil -> max_line(expr)
      end_of_expression -> end_of_expression[:line]
    end
  end

  defp max_line(expr) do
    {_, max} =
      Macro.prewalk(expr, 1, fn
        {_, meta, _} = node, acc when is_list(meta) ->
          lines =
            for key <- [:line, :closing, :end, :end_of_expression],
                value = meta[key],
                do: line_of(value)

          {node, Enum.max([acc | lines])}

        node, acc ->
          {node, acc}
      end)

    max
  end

  defp line_of(line) when is_integer(line), do: line
  defp line_of(meta) when is_list(meta), do: meta[:line] || 0

  # Modules the snippet defines (anywhere) and variables bound at its top
  # level: the run's warnings are filtered with them.
  defp info(ast) do
    {_, modules} =
      Macro.prewalk(ast, [], fn
        {:defmodule, _, [{:__aliases__, _, parts} | _]} = node, acc ->
          {node, [Enum.join(parts, ".") | acc]}

        node, acc ->
          {node, acc}
      end)

    variables =
      for {:=, _, [pattern, _]} <- top_level(ast),
          {name, _, context} <- pattern |> Macro.prewalker() |> Enum.to_list(),
          is_atom(name) and is_atom(context),
          uniq: true,
          do: Atom.to_string(name)

    %{modules: modules, top_level_variables: variables}
  end
end
