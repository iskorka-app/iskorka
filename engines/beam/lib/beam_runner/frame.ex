defmodule BeamRunner.Frame do
  @moduledoc """
  LSP-style framing: a `Content-Length` header (in bytes of the UTF-8 body),
  an empty line, then the body. Other headers are allowed and ignored.

  Header lines may end in `\n` as well as `\r\n`: on Windows the runner reads
  stdin with every `\r\n` turned into `\n`.
  The body survives that, since compact JSON has no raw line breaks (JSON
  escapes them inside strings), so `Content-Length` still holds.

  **Rule for a host on Windows:** write headers with `\n` only
  (`Content-Length: N\n\n`) and bodies as compact JSON. The `\r\n` rewrite
  happens per read, so a `\r` and `\n` that land in different writes lost
  bytes on Windows CI; with `\n` only there is nothing to
  rewrite. `test/node/fd3-channel.mjs` writes frames that way.
  """

  @header_end "\r\n\r\n"
  # The earliest wins; "\r\n\r\n" does not contain "\n\n", so each header has one match.
  @blank_lines ["\r\n\r\n", "\n\n"]
  @length_header "content-length:"
  # A header that does not end within this many bytes is garbage, not a header still arriving.
  @max_header_bytes 4096
  @max_body_bytes 64 * 1024 * 1024

  @spec encode(iodata) :: iodata
  def encode(body),
    do: ["Content-Length: ", Integer.to_string(IO.iodata_length(body)), @header_end, body]

  @doc """
  Splits `buffer` into complete frames. Returns the bodies in order, each as
  `{:ok, body}` or `{:bad_header, skipped}` for bytes that were not a valid
  header and were skipped up to the next `Content-Length:` line, plus the
  incomplete rest to keep for the next chunk.
  """
  @spec decode(binary) :: {[{:ok, binary} | {:bad_header, binary}], binary}
  def decode(buffer), do: decode(buffer, [])

  defp decode(buffer, acc) do
    case :binary.match(buffer, @blank_lines) do
      :nomatch when byte_size(buffer) > @max_header_bytes ->
        resync(buffer, acc)

      :nomatch ->
        {Enum.reverse(acc), buffer}

      {header_size, blank_size} ->
        {header, after_header} = :erlang.split_binary(buffer, header_size)
        {_blank, rest} = :erlang.split_binary(after_header, blank_size)

        case content_length(header) do
          {:ok, length} when byte_size(rest) >= length ->
            {body, rest} = :erlang.split_binary(rest, length)
            decode(rest, [{:ok, body} | acc])

          {:ok, _length} ->
            {Enum.reverse(acc), buffer}

          :error ->
            resync(buffer, acc)
        end
    end
  end

  # Skips to the next line that starts a header, so one broken frame does not
  # take the rest of the stream with it.
  defp resync(buffer, acc) do
    case :binary.match(ascii_downcase(buffer), "\n" <> @length_header) do
      {position, _} ->
        {skipped, rest} = :erlang.split_binary(buffer, position + 1)
        decode(rest, [{:bad_header, skipped} | acc])

      :nomatch ->
        # The last line may be the start of a header that the next chunk completes.
        keep_from =
          case :binary.matches(buffer, "\n") do
            [] -> byte_size(buffer)
            matches -> (matches |> List.last() |> elem(0)) + 1
          end

        {skipped, rest} = :erlang.split_binary(buffer, keep_from)
        {Enum.reverse([{:bad_header, skipped} | acc]), rest}
    end
  end

  # Byte for byte, so positions in the result are positions in the input.
  defp ascii_downcase(binary),
    do: for(<<byte <- binary>>, into: "", do: <<if(byte in ?A..?Z, do: byte + 32, else: byte)>>)

  # Every header line must be `name: value`; one that is not makes the whole
  # header bad, so garbage before a header is reported, not taken as a line.
  defp content_length(header) do
    lines =
      for line <- String.split(header, ["\r\n", "\n"]), do: String.split(line, ":", parts: 2)

    if Enum.all?(lines, &match?([_, _], &1)) do
      Enum.find_value(lines, :error, fn [name, value] ->
        if String.downcase(String.trim(name)) == "content-length", do: parse_length(value)
      end)
    else
      :error
    end
  end

  defp parse_length(value) do
    case Integer.parse(String.trim(value)) do
      {length, ""} when length >= 0 and length <= @max_body_bytes -> {:ok, length}
      _ -> :error
    end
  end
end
