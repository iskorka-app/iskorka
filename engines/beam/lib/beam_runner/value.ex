defmodule BeamRunner.Value do
  @moduledoc """
  A term as a value tree of protocol 0.4 (`ValueNode`), taken the moment the
  entry is made: containers at depth 2 or deeper come without children (the
  root is depth 0, as in the JS engine), at most 100 items, strings cut at
  10 000 characters with the full length given. Terms are immutable, so a
  preview never goes stale.

  **No user code runs**, as in the JS engine. An exception's
  message comes from its `message` field, or from `Exception.message/1` only
  for a module loaded from a file (Elixir, OTP, dependencies), never for one
  tab code defined. A struct's `repr` (its own text, such as `1..3` or
  `~D[2026-11-24]`) comes from its `Inspect` implementation only when that
  implementation and every struct inside the term were loaded from files.

  The kinds:

  - `nil`, booleans, integers and floats (as text in Elixir's notation:
    `1`, `1.0`, bignums in full), UTF-8 binaries (`string`);
  - atoms (`atom`, as Elixir writes them), tuples (`tuple`), binaries that
    are not UTF-8 (`bytes`), pids, references and ports (`ref`);
  - lists (`array`, with `hint` for a keyword list or a printable charlist;
    an improper list is named `ImproperList` and its tail is its last item),
    maps (`map`, keys as trees), `MapSet` (`set`), `Regex` (`regexp`),
    exceptions (`error`), functions (`function`);
  - structs (`object` named after the module), dates and times among them;
  - a bitstring that is not a binary is `opaque` with its size in bits.

  **Big terms** stay cheap: a map is walked with an iterator for its first
  100 entries (the order `value/expand` pages in too), a tuple by index. A
  binary over 1 MiB is checked as UTF-8 by its first bytes only and gives
  `byteLength` instead of `length`: counting characters of 100 MB takes most
  of a second.
  """

  alias BeamRunner.Value.Gleam

  @preview_depth 2
  @max_items 100
  @max_string_length 10_000
  @exact_string_bytes 1_048_576
  # Enough bytes for 10 000 characters of up to 4 bytes.
  @string_prefix_bytes 4 * @max_string_length
  # A repr longer than this is a dump, not a name: the fields show it better.
  @max_repr_length 1000
  # How deep `repr` looks for tab code's structs before it trusts a term.
  @repr_check_depth 3
  # Up to this many keys a map is paged in key order, as Elixir printed maps
  # before OTP 26: the VM's own order follows its atom table, which differs
  # between VMs. A bigger map keeps the VM's order: sorting a million keys for
  # each page costs too much.
  @sorted_map_max_keys 32
  # A list this long is not walked for a hint (keyword list or charlist).
  @hint_check_length 10_000
  # In the order Elixir writes them: ~r/a+/iu.
  @regex_flags [
    caseless: "i",
    unicode: "u",
    multiline: "m",
    dotall: "s",
    extended: "x",
    ungreedy: "U",
    firstline: "f"
  ]

  @typedoc "Whose values: Elixir's, or Gleam's on the BEAM (`BeamRunner.Value.Gleam`)."
  @type notation :: :elixir | :gleam

  @typedoc "Gives a cut container at `path` (from the root) a handle, or nil when values are not kept."
  @type handle_fun :: ([term] -> pos_integer) | nil

  @doc """
  The preview of `term`. With `handle`, every container the preview cut (by
  depth or by item count) gets the handle `handle.(path)` returns for it,
  `path` being the steps from `term` down to it.
  """
  @spec preview(term, handle_fun, notation) :: map
  def preview(term, handle \\ nil, notation \\ :elixir),
    do: node(term, %{depth: 0, path: [], handle: handle, notation: notation})

  @doc """
  A page of the children of the container at `path` in `root` (`value/expand`):
  each child one level below the root of the page, so its own children show
  and their children are cut again, with handles.
  """
  @spec expand(term, [term], non_neg_integer, pos_integer, handle_fun, notation) :: map
  def expand(root, path, offset, limit, handle, notation \\ :elixir) do
    target = navigate(root, path)
    {:container, _base, key, total} = shape(target, notation)

    children =
      for {label, child, step} <- page(target, offset, limit, notation) do
        value = node(child, %{depth: 1, path: path ++ [step], handle: handle, notation: notation})
        label |> child_label(key, notation) |> Map.put(:value, value)
      end

    %{kind: "children", total: total, children: children}
  end

  defp child_label({:index, index}, _key, _notation), do: %{name: Integer.to_string(index)}
  defp child_label({:field, field}, _key, _notation), do: %{name: property_key(field)}

  defp child_label({:key, key}, _key, notation),
    do: %{key: node(key, %{depth: 1, path: [], handle: nil, notation: notation})}

  defp child_label(:none, _key, _notation), do: %{}

  defp node(term, walk) do
    case shape(term, walk.notation) do
      {:leaf, node} -> node
      {:container, base, key, total} -> container(term, base, key, total, walk)
    end
  end

  defp shape(term, :gleam) do
    case Gleam.shape(term) do
      :elixir -> shape(term)
      shape -> shape
    end
  end

  defp shape(term, :elixir), do: shape(term)

  defp page(term, offset, count, :gleam) do
    case Gleam.page(term, offset, count) do
      :elixir -> page(term, offset, count)
      page -> page
    end
  end

  defp page(term, offset, count, :elixir), do: page(term, offset, count)

  defp container(term, base, key, total, walk) do
    base =
      if walk.depth < @preview_depth do
        children =
          for {label, child, step} <- page(term, 0, @max_items, walk.notation),
              do: preview_child(label, child, step, walk)

        Map.put(base, key, children)
      else
        base
      end

    cut? = walk.depth >= @preview_depth or total > @max_items
    if cut? and walk.handle, do: Map.put(base, :handle, walk.handle.(walk.path)), else: base
  end

  defp preview_child(label, child, step, walk) do
    child_walk = %{walk | depth: walk.depth + 1, path: walk.path ++ [step]}

    case label do
      {:key, key} ->
        %{key: node(key, %{child_walk | handle: nil}), value: node(child, child_walk)}

      {:field, field} ->
        %{key: property_key(field), value: node(child, child_walk)}

      _ ->
        node(child, child_walk)
    end
  end

  # What a term is: a leaf with its node, or a container with its node
  # without children, the key its children go under and how many there are.
  defp shape(nil), do: {:leaf, %{kind: "null"}}
  defp shape(boolean) when is_boolean(boolean), do: {:leaf, %{kind: "boolean", value: boolean}}
  defp shape(atom) when is_atom(atom), do: {:leaf, %{kind: "atom", text: inspect(atom)}}

  defp shape(integer) when is_integer(integer),
    do: {:leaf, %{kind: "number", value: Integer.to_string(integer)}}

  defp shape(float) when is_float(float),
    do: {:leaf, %{kind: "number", value: Float.to_string(float)}}

  defp shape(binary) when is_binary(binary) do
    case string_node(binary) do
      nil ->
        {:container, %{kind: "bytes", byteLength: byte_size(binary)}, :items, byte_size(binary)}

      node ->
        {:leaf, node}
    end
  end

  defp shape(bitstring) when is_bitstring(bitstring),
    do: {:leaf, %{kind: "opaque", typeName: "Bitstring(#{bit_size(bitstring)} bits)"}}

  defp shape(list) when is_list(list) do
    case proper_length(list, 0) do
      {:improper, count} ->
        {:container, %{kind: "array", typeName: "ImproperList", length: count + 1}, :items,
         count + 1}

      length ->
        {:container, put_hint(%{kind: "array", length: length}, list, length), :items, length}
    end
  end

  defp shape(tuple) when is_tuple(tuple),
    do: {:container, %{kind: "tuple", size: tuple_size(tuple)}, :items, tuple_size(tuple)}

  defp shape(%MapSet{} = set),
    do:
      {:container, %{kind: "set", typeName: "MapSet", size: MapSet.size(set)}, :items,
       MapSet.size(set)}

  defp shape(%Regex{} = regex),
    do: {:leaf, %{kind: "regexp", source: regex.source, flags: regex_flags(regex)}}

  defp shape(%{__exception__: true, __struct__: module} = exception),
    do: {:leaf, %{kind: "error", name: inspect(module), message: exception_message(exception)}}

  defp shape(%{__struct__: module} = struct) when is_atom(module) do
    size = map_size(struct) - 1
    base = %{kind: "object", typeName: inspect(module), size: size}

    base =
      case repr(struct) do
        nil -> base
        text -> Map.put(base, :repr, text)
      end

    {:container, base, :properties, size}
  end

  defp shape(map) when is_map(map),
    do: {:container, %{kind: "map", size: map_size(map)}, :entries, map_size(map)}

  defp shape(function) when is_function(function),
    do: {:leaf, %{kind: "function", name: inspect(function)}}

  defp shape(pid) when is_pid(pid),
    do: {:leaf, %{kind: "ref", typeName: "PID", text: inspect(pid)}}

  defp shape(reference) when is_reference(reference),
    do: {:leaf, %{kind: "ref", typeName: "Reference", text: inspect(reference)}}

  defp shape(port) when is_port(port),
    do: {:leaf, %{kind: "ref", typeName: "Port", text: inspect(port)}}

  # Elixir prints a keyword list and a list of printable characters in their
  # own way; the client needs to know which one it has (protocol 0.4).
  defp put_hint(node, list, length) when length > 0 and length <= @hint_check_length do
    cond do
      Keyword.keyword?(list) -> Map.put(node, :hint, "keyword")
      List.ascii_printable?(list) -> Map.put(node, :hint, "charlist")
      true -> node
    end
  end

  defp put_hint(node, _list, _length), do: node

  # A struct's own text from its Inspect implementation, when that runs no tab code.
  defp repr(struct) do
    impl = Inspect.impl_for(struct)

    if impl not in [nil, Inspect.Any] and inspect_safe?(struct, 0) do
      text = inspect(struct, limit: @max_items, printable_limit: @max_string_length)
      if String.length(text) <= @max_repr_length, do: text
    end
  rescue
    _ -> nil
  end

  # Inspect walks into fields, so every struct inside must be printed by code from files.
  defp inspect_safe?(_term, depth) when depth > @repr_check_depth, do: false

  defp inspect_safe?(%{__struct__: module} = struct, depth) when is_atom(module) do
    impl = Inspect.impl_for(struct)

    (impl == Inspect.Any or (loaded_from_file?(impl) and loaded_from_file?(module))) and
      struct |> Map.delete(:__struct__) |> Map.values() |> all_inspect_safe?(depth + 1)
  end

  defp inspect_safe?(map, depth) when is_map(map),
    do:
      map_entries(map, 0, @max_items + 1)
      |> Enum.flat_map(&Tuple.to_list/1)
      |> all_inspect_safe?(depth + 1)

  defp inspect_safe?(list, depth) when is_list(list),
    do: list |> list_take(@max_items + 1) |> all_inspect_safe?(depth + 1)

  defp inspect_safe?(tuple, depth) when is_tuple(tuple),
    do: tuple |> Tuple.to_list() |> all_inspect_safe?(depth + 1)

  defp inspect_safe?(_term, _depth), do: true

  # More items than Inspect prints with its limit means some are never looked at: not trusted.
  defp all_inspect_safe?(terms, depth),
    do: length(terms) <= @max_items and Enum.all?(terms, &inspect_safe?(&1, depth))

  # Tab code's modules live in memory: :code.which/1 gives [] for them.
  defp loaded_from_file?(module) do
    case :code.which(module) do
      path when is_list(path) and path != [] -> true
      :preloaded -> true
      _ -> false
    end
  end

  # A page of a container's children: {label, child, step}. The label is how
  # the child is named ({:index, i}, {:field, f}, {:key, k} or :none), the
  # step how `navigate/2` finds it again.
  defp page(binary, offset, count) when is_binary(binary) do
    length = max(min(count, byte_size(binary) - offset), 0)
    bytes = if length > 0, do: :binary.bin_to_list(binary, offset, length), else: []
    for {byte, i} <- Enum.with_index(bytes, offset), do: {{:index, i}, byte, i}
  end

  defp page(list, offset, count) when is_list(list) do
    for {child, i} <- Enum.with_index(list_slice(list, offset, count), offset),
        do: {{:index, i}, child, i}
  end

  defp page(tuple, offset, count) when is_tuple(tuple) do
    for i <- offset..(min(offset + count, tuple_size(tuple)) - 1)//1,
        do: {{:index, i}, elem(tuple, i), i}
  end

  defp page(%MapSet{} = set, offset, count) do
    for {child, i} <- set |> Enum.drop(offset) |> Enum.take(count) |> Enum.with_index(offset),
        do: {:none, child, i}
  end

  defp page(%{__struct__: _} = struct, offset, count) do
    for {field, value} <- struct_entries(struct, offset, count),
        do: {{:field, field}, value, {:field, field}}
  end

  defp page(map, offset, count) when is_map(map) do
    for {key, value} <- map_entries(map, offset, count), do: {{:key, key}, value, {:key, key}}
  end

  # The child at each step of `path`.
  defp navigate(term, []), do: term

  # A member of a Gleam Set, which is its own step.
  defp navigate(_set, [{:member, member} | rest]), do: navigate(member, rest)

  defp navigate(list, [index | rest]) when is_list(list),
    do: list |> list_slice(index, 1) |> hd() |> navigate(rest)

  defp navigate(tuple, [index | rest]) when is_tuple(tuple),
    do: tuple |> elem(index) |> navigate(rest)

  defp navigate(%MapSet{} = set, [index | rest]), do: set |> Enum.at(index) |> navigate(rest)

  defp navigate(struct, [{:field, field} | rest]) when is_map(struct),
    do: struct |> Map.fetch!(field) |> navigate(rest)

  defp navigate(map, [{:key, key} | rest]) when is_map(map),
    do: map |> Map.fetch!(key) |> navigate(rest)

  # Elements of a list from `offset`, a tail of an improper list last.
  defp list_slice(list, 0, count), do: list_take(list, count)
  defp list_slice([_ | tail], offset, count), do: list_slice(tail, offset - 1, count)
  defp list_slice(_tail_or_empty, _offset, _count), do: []

  defp list_take(_list, 0), do: []
  defp list_take([], _count), do: []
  defp list_take([head | tail], count), do: [head | list_take(tail, count - 1)]
  defp list_take(tail, _count), do: [tail]

  # A UTF-8 binary as a string node, or nil for bytes that are not UTF-8.
  defp string_node(binary) when byte_size(binary) <= @exact_string_bytes do
    cond do
      not String.valid?(binary) ->
        nil

      String.length(binary) > @max_string_length ->
        %{
          kind: "string",
          value: String.slice(binary, 0, @max_string_length),
          length: String.length(binary)
        }

      true ->
        %{kind: "string", value: binary}
    end
  end

  defp string_node(binary) do
    case :unicode.characters_to_binary(binary_part(binary, 0, @string_prefix_bytes)) do
      valid when is_binary(valid) ->
        %{
          kind: "string",
          value: String.slice(valid, 0, @max_string_length),
          byteLength: byte_size(binary)
        }

      {:incomplete, valid, _rest} ->
        %{
          kind: "string",
          value: String.slice(valid, 0, @max_string_length),
          byteLength: byte_size(binary)
        }

      {:error, _valid, _rest} ->
        nil
    end
  end

  defp property_key(key) when is_atom(key), do: Atom.to_string(key)
  # A Gleam record's label or position (`BeamRunner.Value.Gleam`).
  defp property_key(key) when is_binary(key), do: key
  defp property_key(key), do: inspect(key)

  @doc "The first `count` entries of `map` after skipping `offset`: in key order for a small map, the VM's order for a big one."
  def map_entries(map, offset, count) do
    map
    |> map_iterator()
    |> :maps.next()
    |> Stream.unfold(fn
      :none -> nil
      {key, value, iterator} -> {{key, value}, :maps.next(iterator)}
    end)
    |> Stream.drop(offset)
    |> Enum.take(count)
  end

  defp map_iterator(map) when map_size(map) <= @sorted_map_max_keys,
    do: :maps.iterator(map, :ordered)

  defp map_iterator(map), do: :maps.iterator(map)

  # A struct's fields in the order its module defines them, as Elixir prints
  # them; a struct that does not match its definition is paged as a map.
  defp struct_entries(%{__struct__: module} = struct, offset, count) do
    fields = Map.delete(struct, :__struct__)

    with true <- Code.ensure_loaded?(module) and function_exported?(module, :__info__, 1),
         defined when is_list(defined) <- module.__info__(:struct),
         names = Enum.map(defined, & &1.field),
         true <- length(names) == map_size(fields) and Enum.all?(names, &is_map_key(fields, &1)) do
      for name <- names |> Enum.drop(offset) |> Enum.take(count),
          do: {name, Map.fetch!(fields, name)}
    else
      _ -> map_entries(fields, offset, count)
    end
  end

  defp proper_length([], count), do: count
  defp proper_length([_ | tail], count), do: proper_length(tail, count + 1)
  defp proper_length(_tail, count), do: {:improper, count}

  defp regex_flags(%Regex{} = regex) do
    case Regex.opts(regex) do
      opts when is_list(opts) -> for {opt, flag} <- @regex_flags, opt in opts, into: "", do: flag
      opts when is_binary(opts) -> opts
    end
  end

  # Tab code's own exception modules live in memory (`:code.which/1` is []):
  # their message/1 is user code and is not called.
  defp exception_message(%{message: message}) when is_binary(message), do: message

  defp exception_message(%{__struct__: module} = exception) do
    if :code.which(module) == [], do: "", else: Exception.message(exception)
  rescue
    _ -> ""
  end
end
