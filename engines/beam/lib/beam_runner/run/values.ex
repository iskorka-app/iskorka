defmodule BeamRunner.Run.Values do
  @moduledoc """
  The values of a run behind its handles, in the ETS table its collector
  owns.

  A preview that cut a container stores the previewed term once, as a root,
  and a row per handle: the handle, its root and the path from the root to
  the container. Terms are immutable, so expanding later shows exactly what
  the entry showed. Nothing is stored for a preview that cut nothing.
  """

  alias BeamRunner.Value

  @doc """
  Writes the run's values in `notation` (`:elixir` unless said): a Gleam run
  says `:gleam` before its code runs.
  """
  def use_notation(nil, _notation), do: :ok
  def use_notation(table, notation), do: :ets.insert(table, {:notation, notation})

  @doc """
  The preview of `term` with handles in `table` (no handles when `table` is
  nil, e.g. outside a run).
  """
  def preview(term, nil), do: Value.preview(term)

  def preview(term, table) do
    root = :erlang.unique_integer([:positive])

    handle = fn path ->
      store_root_once(table, root, term)
      new_handle(table, root, path)
    end

    node = Value.preview(term, handle, notation(table))
    Process.delete({:beam_runner_root_stored, root})
    node
  end

  defp notation(table) do
    case :ets.lookup(table, :notation) do
      [{:notation, notation}] -> notation
      [] -> :elixir
    end
  end

  # The root goes in with the first handle that needs it, and only once.
  defp store_root_once(table, root, term) do
    key = {:beam_runner_root_stored, root}

    unless Process.get(key) do
      :ets.insert(table, {{:root, root}, term})
      Process.put(key, true)
    end
  end

  @doc "A page of the children behind `handle`, or `:expired` when the table has no such handle."
  def expand(table, handle, offset, limit) do
    with [{^handle, root, path}] <- :ets.lookup(table, handle),
         [{_, term}] <- :ets.lookup(table, {:root, root}) do
      {:ok,
       Value.expand(term, path, offset, limit, &new_handle(table, root, &1), notation(table))}
    else
      _ -> :expired
    end
  end

  defp new_handle(table, root, path) do
    handle = :erlang.unique_integer([:positive])
    :ets.insert(table, {handle, root, path})
    handle
  end
end
