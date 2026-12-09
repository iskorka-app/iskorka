defmodule BeamRunner.Magic do
  @moduledoc """
  `#?` comments and logpoints: an entry with the value of the
  expression on that line, each time the line runs.

  **The target** of a line is the outermost value expression that ends on
  it, as the JS engine's rule puts it with "the last character before
  the comment": a pipeline step on its line, the condition of `if … do #?`,
  a whole call when its `fn` ends on the line too. Once a line is shown,
  nothing inside the shown expression is shown again for that line, so a
  one-line `Enum.map(list, fn x -> x * 2 end) #?` shows the mapped list once.
  A multi-line `fn` body line is its own target: one entry per call.

  - `x = expr #?` shows what is bound: the right side is wrapped, the pattern
    stays a pattern.
  - `for x <- list do #?` shows the generator's variables at each iteration
    (one variable as its value, several as a map), like `/*?*/ {` on a JS
    `for`.
  - `#? expression` shows the expression with `$` as the line's value; if it
    raises, the entry shows the error and the run goes on.
  - Patterns are never touched (`=` left sides, `->` and `def` heads, `<-`
    left sides), nor are directives, module attributes, captures or quotes.

  Lines with nothing to show (after `alias`, a `defmodule … do`, a blank
  line) become `run/diagnostics`.

  The plain AST (what is compiled) and the located one (literals wrapped
  with their lines, from the same source) are walked side by side: lines
  come from the located one, changes go to the plain one.
  """

  alias BeamRunner.Probe

  @dollar :beam_runner_dollar
  @not_values [
    :__block__,
    :->,
    :<-,
    :when,
    :"::",
    :|,
    :^,
    :@,
    :&,
    :__aliases__,
    :.,
    :quote,
    :unquote,
    :unquote_splicing
  ]
  @directives [:alias, :import, :require, :use]
  @definitions [:def, :defp, :defmacro, :defmacrop, :defguard, :defguardp, :defdelegate]
  @modules [:defmodule, :defprotocol, :defimpl]

  @type line_spec :: %{source: String.t(), transform: Macro.t() | nil}

  @doc """
  The lines to show: `#?` comments win over logpoints on the same line.
  Returns the specs by line and diagnostics for `#? expression`s that do not
  parse.
  """
  @spec lines([map], [pos_integer]) :: {%{pos_integer => line_spec}, [map]}
  def lines(comments, logpoints) do
    logpoint_specs =
      for line <- logpoints,
          is_integer(line) and line > 0,
          into: %{},
          do: {line, %{source: "logpoint", transform: nil}}

    Enum.reduce(comments, {logpoint_specs, []}, fn %{line: line, text: text},
                                                   {specs, diagnostics} ->
      case magic_text(text) do
        nil ->
          {specs, diagnostics}

        "" ->
          {Map.put(specs, line, %{source: "magic-comment", transform: nil}), diagnostics}

        expression ->
          case Code.string_to_quoted(String.replace(expression, "$", Atom.to_string(@dollar))) do
            {:ok, transform} ->
              {Map.put(specs, line, %{source: "magic-comment", transform: transform}),
               diagnostics}

            {:error, _} ->
              diagnostic = %{line: line, message: "#? expression does not parse: #{expression}"}

              {Map.put(specs, line, %{source: "magic-comment", transform: nil}),
               [diagnostic | diagnostics]}
          end
      end
    end)
  end

  defp magic_text("#?" <> rest), do: String.trim(rest)
  defp magic_text(_comment), do: nil

  @doc """
  Instruments one top-level expression. Returns the new plain expression,
  whether the expression itself was shown (then it is not auto-logged), and
  the lines that got a target.
  """
  def instrument(plain, _located, specs) when map_size(specs) == 0,
    do: {plain, false, MapSet.new()}

  def instrument(plain, located, specs) do
    ctx = %{specs: specs, covered: MapSet.new()}
    root_shown? = value?(plain) and Map.has_key?(specs, end_line(located))
    {node, shown} = walk(plain, located, ctx, MapSet.new())
    {node, root_shown?, shown}
  end

  @doc "Diagnostics for lines nothing could be shown on."
  def unshown(specs, shown_lines) do
    for {line, spec} <- specs,
        not MapSet.member?(shown_lines, line),
        do: %{line: line, message: unshown_message(spec.source)}
  end

  defp unshown_message("logpoint"), do: "logpoint: there is no expression to show on this line"
  defp unshown_message(_magic), do: "#?: there is no expression to show on this line"

  # The located node of a plain literal, list or 2-tuple is the literal
  # wrapped in a block that carries its line.
  defp unwrap({:__block__, meta, [inner]}, plain)
       when not is_tuple(plain) or elem(plain, 0) != :__block__ do
    if Keyword.has_key?(meta, :line), do: inner, else: {:__block__, meta, [inner]}
  end

  defp unwrap(located, _plain), do: located

  defp walk(plain, located, ctx, shown) do
    line = end_line(located)

    if value?(plain) and Map.has_key?(ctx.specs, line) and not MapSet.member?(ctx.covered, line) do
      covered = %{ctx | covered: MapSet.put(ctx.covered, line)}
      {inner, shown} = walk_children(plain, unwrap(located, plain), covered, shown)
      {show(inner, line, ctx.specs[line]), MapSet.put(shown, line)}
    else
      walk_children(plain, unwrap(located, plain), ctx, shown)
    end
  end

  # x = expr: the pattern stays, the bound value is shown.
  defp show({:=, meta, [pattern, right]}, line, spec),
    do: {:=, meta, [pattern, probe(right, line, spec)]}

  defp show(node, line, spec), do: probe(node, line, spec)

  defp probe(node, line, %{source: source, transform: nil}),
    do: quote(line: line, do: unquote(Probe).magic(unquote(line), unquote(source), unquote(node)))

  defp probe(node, line, %{source: source, transform: transform}) do
    dollar = Macro.var(@dollar, nil)

    quote line: line do
      unquote(Probe).magic(unquote(line), unquote(source), unquote(node), fn unquote(dollar) ->
        unquote(transform)
      end)
    end
  end

  # Children, with patterns, heads and directives left alone.
  defp walk_children({form, _, _} = plain, _located, _ctx, shown)
       when form in @directives or form in [:@, :&, :quote, :"::"],
       do: {plain, shown}

  defp walk_children({:=, meta, [pattern, right]}, {:=, _, [_, located_right]}, ctx, shown) do
    {right, shown} = walk(right, located_right, ctx, shown)
    {{:=, meta, [pattern, right]}, shown}
  end

  defp walk_children({:->, meta, [heads, body]}, {:->, _, [_, located_body]}, ctx, shown) do
    {body, shown} = walk(body, located_body, ctx, shown)
    {{:->, meta, [heads, body]}, shown}
  end

  defp walk_children({:<-, meta, [pattern, enum]}, {:<-, _, [_, located_enum]}, ctx, shown) do
    {enum, shown} = walk(enum, located_enum, ctx, shown)
    {{:<-, meta, [pattern, enum]}, shown}
  end

  defp walk_children({form, meta, [head | rest]}, {form, _, [_ | located_rest]}, ctx, shown)
       when form in @definitions or form in @modules do
    {rest, shown} = walk_list(rest, located_rest, ctx, shown)
    {{form, meta, [head | rest]}, shown}
  end

  # The line of a generator shows its variables, not the enumerable: that
  # line is taken before the generators are walked.
  defp walk_children({:for, meta, args}, {:for, _, located_args}, ctx, shown)
       when is_list(args) do
    lines = generator_lines(args, located_args, ctx)

    inner = %{
      ctx
      | covered:
          Enum.reduce(lines, ctx.covered, fn {line, _}, covered -> MapSet.put(covered, line) end)
    }

    {args, shown} = walk_list(args, located_args, inner, shown)
    show_generators({:for, meta, args}, lines, ctx, shown)
  end

  # A remote call: the callee (a module or a value with a field) is not shown.
  defp walk_children({{:., _, _} = callee, meta, args}, {_, _, located_args}, ctx, shown)
       when is_list(args) do
    {args, shown} = walk_list(args, located_args, ctx, shown)
    {{callee, meta, args}, shown}
  end

  defp walk_children({form, meta, args}, {_, _, located_args}, ctx, shown)
       when is_list(args) and is_list(located_args) do
    {args, shown} = walk_list(args, located_args, ctx, shown)
    {{form, meta, args}, shown}
  end

  # A keyword list (`do:` blocks, options): only the values are walked, the
  # pairs are not values of their own.
  defp walk_children(list, located, ctx, shown) when is_list(list) and is_list(located) do
    if keyword_list?(list) do
      Enum.zip(list, located)
      |> Enum.map_reduce(shown, fn {{key, value}, {_located_key, located_value}}, shown ->
        {value, shown} = walk(value, located_value, ctx, shown)
        {{key, value}, shown}
      end)
    else
      walk_list(list, located, ctx, shown)
    end
  end

  defp walk_children({left, right}, {located_left, located_right}, ctx, shown) do
    {left, shown} = walk(left, located_left, ctx, shown)
    {right, shown} = walk(right, located_right, ctx, shown)
    {{left, right}, shown}
  end

  defp walk_children(plain, _located, _ctx, shown), do: {plain, shown}

  defp walk_list(plain, located, ctx, shown) do
    Enum.zip(plain, located)
    |> Enum.map_reduce(shown, fn {plain, located}, shown -> walk(plain, located, ctx, shown) end)
  end

  # `for x <- list do #?`: the generator's variables at the start of each iteration.
  defp generator_lines(args, located_args, ctx) do
    for {{:<-, _, [pattern, _]}, located} <- Enum.zip(args, located_args),
        line = end_line(located),
        Map.has_key?(ctx.specs, line) and not MapSet.member?(ctx.covered, line),
        do: {line, pattern}
  end

  defp show_generators({:for, meta, args}, lines, ctx, shown) do
    opts = List.last(args)

    # With `reduce:` the body is `acc -> …` clauses: nothing goes in front of them.
    if lines != [] and Keyword.keyword?(opts) and Keyword.has_key?(opts, :do) and
         not Keyword.has_key?(opts, :reduce) do
      # Generators on one line make one entry with all their variables.
      probes =
        for {line, patterns} <- Enum.group_by(lines, &elem(&1, 0), &elem(&1, 1)),
            do: probe(variables(patterns), line, ctx.specs[line])

      opts = Keyword.put(opts, :do, {:__block__, [], probes ++ [Keyword.fetch!(opts, :do)]})
      shown = Enum.reduce(lines, shown, fn {line, _}, shown -> MapSet.put(shown, line) end)
      {{:for, meta, List.replace_at(args, -1, opts)}, shown}
    else
      {{:for, meta, args}, shown}
    end
  end

  defp variables(pattern) do
    {_, vars} =
      Macro.prewalk(pattern, [], fn
        {name, _, context} = var, acc when is_atom(name) and is_atom(context) and name != :_ ->
          {var, if(String.starts_with?(Atom.to_string(name), "_"), do: acc, else: [var | acc])}

        node, acc ->
          {node, acc}
      end)

    case Enum.reverse(Enum.uniq(vars)) do
      [var] -> var
      vars -> {:%{}, [], for({name, _, _} = var <- vars, do: {name, var})}
    end
  end

  # What can be shown: an expression that makes a value.
  defp value?({form, _, args}) when is_atom(form) and is_list(args),
    do:
      form not in @not_values and form not in @directives and form not in @definitions and
        form not in @modules

  defp value?({{:., _, _}, _, args}) when is_list(args), do: true
  defp value?({name, _, context}) when is_atom(name) and is_atom(context), do: true

  # A keyword list is a macro's options (`do:` blocks) and a list of `->`
  # the clauses of a `case`: neither is shown.
  defp value?(list) when is_list(list),
    do: not keyword_list?(list) and not Enum.any?(list, &match?({:->, _, _}, &1))

  defp value?({_, _}), do: true
  defp value?(literal), do: is_number(literal) or is_atom(literal) or is_binary(literal)

  defp keyword_list?([_ | _] = list), do: Enum.all?(list, &match?({key, _} when is_atom(key), &1))
  defp keyword_list?(_), do: false

  # The last line of a located node: the deepest line in it.
  defp end_line(located) do
    {_, max} =
      Macro.prewalk(located, 0, fn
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
end
