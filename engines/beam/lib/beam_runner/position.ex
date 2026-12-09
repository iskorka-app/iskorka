defmodule BeamRunner.Position do
  @moduledoc """
  Columns as the protocol counts them: 0-based UTF-16 code units, as Monaco
  does. Elixir reports 1-based columns in code points (an emoji is one code
  point but two UTF-16 units).
  """

  @doc "UTF-16 column (0-based) of the 1-based code point `column` on `line` of `code`."
  @spec utf16_column(String.t(), pos_integer, pos_integer) :: non_neg_integer
  def utf16_column(code, line, column) do
    text = code |> String.split(["\r\n", "\n"]) |> Enum.at(line - 1, "")
    prefix = text |> String.to_charlist() |> Enum.take(max(column - 1, 0))

    Enum.reduce(prefix, 0, fn code_point, units ->
      units + if(code_point > 0xFFFF, do: 2, else: 1)
    end)
  end
end
