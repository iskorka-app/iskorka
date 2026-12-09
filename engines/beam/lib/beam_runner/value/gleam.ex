defmodule BeamRunner.Value.Gleam do
  @moduledoc """
  Terms of a Gleam run as Gleam values, in the kinds a Gleam tab on
  JavaScript sends, so the client writes both targets alike. The rule:
  where the targets only store a value differently it looks the same,
  where the value itself differs it does not (`1.0` here, `1` on
  JavaScript).

  - `Nil` is `undefined`, as on JavaScript; `True` and `False` are booleans.
  - A record is a tuple tagged with an atom: `User(name: "Ann", age: 31)` is
    `{user, <<"Ann">>, 31}`. The tag and the size find the variant and its
    labels in the run's table (the tab's types and the vendored packages').
    A tag no table knows, or two variants share, but that a Gleam
    constructor could have made, is written by position, as Gleam's own
    `inspect` does; any other tuple is a tuple. A variant without fields is
    a bare atom.
  - A map is a Dict, `{set, Map}` a Set, a list of small integers a list.
  - A function is `//fn(a) { ... }`, a bit array that is not whole bytes
    `<<1, 2:size(3)>>`, a pid, reference or port `//erl(…)`, as Gleam writes
    them.

  Strings, bytes, integers and plain tuples are as `BeamRunner.Value` makes
  them (`:elixir`).
  """

  alias BeamRunner.Value

  @doc "The shape of `term` as `BeamRunner.Value` takes it, or `:elixir` where the two agree."
  def shape(nil), do: {:leaf, %{kind: "undefined"}}
  def shape(boolean) when is_boolean(boolean), do: :elixir
  def shape(atom) when is_atom(atom), do: {:leaf, constructor(atom)}

  def shape(float) when is_float(float),
    do: {:leaf, %{kind: "number", value: float |> :io_lib_format.fwrite_g() |> to_string()}}

  def shape(list) when is_list(list) do
    case proper_length(list, 0) do
      :improper -> :elixir
      length -> {:container, %{kind: "array", length: length}, :items, length}
    end
  end

  def shape(map) when is_map(map),
    do:
      {:container, %{kind: "map", typeName: "Dict", size: map_size(map)}, :entries, map_size(map)}

  def shape({:set, members}) when is_map(members),
    do:
      {:container, %{kind: "set", typeName: "Set", size: map_size(members)}, :items,
       map_size(members)}

  def shape(tuple) when is_tuple(tuple) do
    case record(tuple) do
      nil ->
        :elixir

      {variant, _labels} when tuple_size(tuple) == 1 ->
        {:leaf, object(variant)}

      {variant, _labels} ->
        {:container, object(variant, tuple_size(tuple) - 1), :properties, tuple_size(tuple) - 1}
    end
  end

  def shape(function) when is_function(function) do
    {:arity, arity} = :erlang.fun_info(function, :arity)
    arguments = Enum.map_join(0..(arity - 1)//1, ", ", &<<?a + rem(&1, 26)>>)
    {:leaf, Map.put(object("fn"), :repr, "//fn(#{arguments}) { ... }")}
  end

  def shape(bits) when is_bitstring(bits) and not is_binary(bits),
    do: {:leaf, Map.put(object("BitArray"), :repr, bit_array(bits))}

  def shape(term) when is_pid(term), do: {:leaf, erlang_term("Pid", term)}
  def shape(term) when is_reference(term), do: {:leaf, erlang_term("Reference", term)}
  def shape(term) when is_port(term), do: {:leaf, erlang_term("Port", term)}
  def shape(_term), do: :elixir

  @doc """
  A page of a record's fields (named by label or position) or a set's
  members, as `BeamRunner.Value` pages; `:elixir` for any other container.
  """
  def page({:set, members}, offset, count) when is_map(members) do
    for {member, _} <- Value.map_entries(members, offset, count),
        do: {:none, member, {:member, member}}
  end

  def page(tuple, offset, count) when is_tuple(tuple) do
    case record(tuple) do
      nil ->
        :elixir

      {_variant, labels} ->
        last = min(offset + count, tuple_size(tuple) - 1)

        for index <- (offset + 1)..last//1 do
          {{:field, label(labels, index - 1)}, elem(tuple, index), index}
        end
    end
  end

  def page(_term, _offset, _count), do: :elixir

  @doc """
  The run's table of record labels from the plan's `labels` (`"tag/size" =>
  [%{"variant", "labels"}]`): `{tag, size} => {variant, labels}`, labels nil
  where variants of other modules share the key and do not agree.
  """
  def labels(table) when is_map(table) do
    for {key, [first | _] = candidates} <- table, into: %{} do
      [tag, size] = String.split(key, "/")
      agreed = Enum.all?(candidates, &(&1 == first))
      {{tag, String.to_integer(size)}, {first["variant"], if(agreed, do: first["labels"])}}
    end
  end

  def labels(_table), do: %{}

  # The variant and labels a tagged tuple stands for, or nil for a plain tuple.
  defp record({}), do: nil

  defp record(tuple) do
    tag = elem(tuple, 0)

    if is_atom(tag) and tag not in [nil, true, false] do
      text = Atom.to_string(tag)
      Map.get(BeamRunner.Gleam.plan().labels, {text, tuple_size(tuple)}) || positional(text)
    end
  end

  defp positional(text) do
    case pascal_case(text) do
      nil -> nil
      variant -> {variant, nil}
    end
  end

  defp label(labels, position) when is_list(labels) do
    case Enum.at(labels, position) do
      label when is_binary(label) -> label
      _ -> Integer.to_string(position)
    end
  end

  defp label(nil, position), do: Integer.to_string(position)

  defp constructor(atom) do
    text = Atom.to_string(atom)

    case pascal_case(text) do
      nil -> Map.put(object("Atom"), :repr, ~s|atom.create("#{text}")|)
      variant -> object(variant)
    end
  end

  defp object(type_name, size \\ 0), do: %{kind: "object", typeName: type_name, size: size}

  defp erlang_term(type_name, term),
    do: Map.put(object(type_name), :repr, "//erl(#{:io_lib.format(~c"~p", [term])})")

  @doc """
  The Gleam name of a constructor's atom, as Gleam's `inspect` reads it
  (`gleam_stdlib.erl`): `h_t_t_p_error` is `HTTPError`; nil for an atom no
  Gleam constructor makes (`Elixir.Foo`, `_x`, `a__b`, `a_`).
  """
  def pascal_case(text) do
    if text =~ ~r/^[a-z][a-z0-9]*(_[a-z0-9]+)*$/ do
      text |> String.split("_") |> Enum.map_join(&String.capitalize(&1, :ascii))
    end
  end

  defp bit_array(bits) do
    whole = div(bit_size(bits), 8)
    rest = rem(bit_size(bits), 8)
    <<bytes::binary-size(^whole), last::size(^rest)>> = bits

    "<<" <>
      Enum.map_join(:binary.bin_to_list(bytes) ++ ["#{last}:size(#{rest})"], ", ", &to_string/1) <>
      ">>"
  end

  defp proper_length([], count), do: count
  defp proper_length([_ | tail], count), do: proper_length(tail, count + 1)
  defp proper_length(_tail, _count), do: :improper
end
