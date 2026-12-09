defmodule BeamRunner.FrameTest do
  use ExUnit.Case, async: true

  alias BeamRunner.Frame

  defp frame(body), do: IO.iodata_to_binary(Frame.encode(body))

  test "should count Content-Length in bytes of the UTF-8 body" do
    # 9 bytes of ASCII, 6 Cyrillic letters × 2, a space, an emoji × 4, 2 closing bytes
    assert frame(~s({"text":"привет 😀"})) == ~s(Content-Length: 28\r\n\r\n{"text":"привет 😀"})
  end

  test "should split several frames that arrive in one chunk" do
    assert Frame.decode(frame("{}") <> frame("[1]")) == {[{:ok, "{}"}, {:ok, "[1]"}], ""}
  end

  test "should keep an incomplete frame until the rest arrives, byte by byte" do
    bytes = frame(~s({"a":"ё"}))

    {frames, rest} =
      bytes
      |> :binary.bin_to_list()
      |> Enum.reduce({[], ""}, fn byte, {frames, rest} ->
        {new, rest} = Frame.decode(rest <> <<byte>>)
        {frames ++ new, rest}
      end)

    assert {frames, rest} == {[{:ok, ~s({"a":"ё"})}], ""}
  end

  # What the runner reads on Windows, where stdin arrives with \r\n turned into \n.
  test "should take header lines that end in a bare line feed" do
    assert Frame.decode("Content-Length: 2\n\n{}" <> frame("[]")) ==
             {[{:ok, "{}"}, {:ok, "[]"}], ""}

    assert Frame.decode("Content-Length: 2\nContent-Type: x\n\n{}") == {[{:ok, "{}"}], ""}
  end

  test "should ignore other headers and their case" do
    assert Frame.decode("content-length: 2\r\nContent-Type: application/json\r\n\r\n{}") ==
             {[{:ok, "{}"}], ""}
  end

  test "should skip a broken header up to the next frame" do
    broken = "Content-Length: nope\r\n\r\n{\"lost\":true}\r\n"
    assert Frame.decode(broken <> frame("{}")) == {[{:bad_header, broken}, {:ok, "{}"}], ""}
  end

  test "should skip garbage without a header end once it is too long to be a header" do
    garbage = String.duplicate("x", 5000) <> "\n"
    assert {[{:bad_header, skipped}, {:ok, "{}"}], ""} = Frame.decode(garbage <> frame("{}"))
    assert skipped == garbage
  end

  test "should keep the last line of skipped garbage in case it starts a header" do
    {[{:bad_header, _}], rest} = Frame.decode("Content-Length: x\r\n\r\njunk\nConte")
    assert rest == "Conte"
    assert Frame.decode(rest <> "nt-Length: 2\r\n\r\n{}") == {[{:ok, "{}"}], ""}
  end
end
