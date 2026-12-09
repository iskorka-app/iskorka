defmodule BeamRunner.PositionTest do
  use ExUnit.Case, async: true

  alias BeamRunner.Position

  test "should count a Cyrillic letter as one UTF-16 unit and an emoji as two" do
    # `)` is the 9th code point of the line; before it: " ё 😀 " space < > space = 9 units.
    assert Position.utf16_column(~s(1\n"ё😀" <> \)), 2, 9) == 9
  end

  test "should give 0 for the first column" do
    assert Position.utf16_column("x", 1, 1) == 0
  end
end
