defmodule BeamRunner.ValueTest do
  # Golden tests: term → value tree of protocol 0.4.
  use ExUnit.Case, async: true

  alias BeamRunner.Test.Box
  alias BeamRunner.Value

  defmodule Point do
    defstruct [:x, :y]
  end

  defp number(text), do: %{kind: "number", value: text}
  defp atom(text), do: %{kind: "atom", text: text}

  describe "terms the JS kinds fit" do
    test "should show nil and booleans as their 0.2 kinds" do
      assert Value.preview(nil) == %{kind: "null"}
      assert Value.preview(true) == %{kind: "boolean", value: true}
    end

    test "should write numbers as Elixir does, bignums in full" do
      assert Value.preview(42) == number("42")
      assert Value.preview(1.0) == number("1.0")
      assert Value.preview(2 ** 100) == number("1267650600228229401496703205376")
    end

    test "should cut a long string by characters and keep its full length" do
      assert %{kind: "string", value: value, length: 10_001} =
               Value.preview(String.duplicate("ё", 10_001))

      assert String.length(value) == 10_000
    end

    test "should show a map with keys as values" do
      assert Value.preview(%{a: 1}) == %{
               kind: "map",
               size: 1,
               entries: [%{key: atom(":a"), value: number("1")}]
             }
    end

    test "should show a MapSet as a set" do
      assert Value.preview(MapSet.new([1])) == %{
               kind: "set",
               typeName: "MapSet",
               size: 1,
               items: [number("1")]
             }
    end

    test "should show a regex with its flags as Elixir writes them" do
      assert Value.preview(~r/a+/iu) == %{kind: "regexp", source: "a+", flags: "iu"}
    end

    test "should show an exception with its name and message" do
      assert Value.preview(%ArgumentError{message: "bad"}) == %{
               kind: "error",
               name: "ArgumentError",
               message: "bad"
             }

      # KeyError has no message of its own: Exception.message/1 builds it (Elixir's code, not the tab's).
      assert %{kind: "error", name: "KeyError", message: "key :x not found" <> _} =
               Value.preview(%KeyError{key: :x, term: %{}})
    end

    test "should show dates and times as Elixir writes them" do
      assert %{kind: "object", typeName: "Date", repr: "~D[2026-11-24]"} =
               Value.preview(~D[2026-11-24])

      assert %{typeName: "DateTime", repr: "~U[2026-11-24 10:00:00Z]"} =
               Value.preview(~U[2026-11-24 10:00:00Z])

      assert %{typeName: "NaiveDateTime", repr: "~N[2026-11-24 10:00:00]"} =
               Value.preview(~N[2026-11-24 10:00:00])

      assert %{typeName: "Time", repr: "~T[10:00:00]"} = Value.preview(~T[10:00:00])
    end

    test "should show a function as Elixir writes it" do
      assert Value.preview(&String.upcase/1) == %{kind: "function", name: "&String.upcase/1"}
    end
  end

  describe "BEAM terms (protocol 0.4)" do
    test "should show an atom and a tuple as their own kinds" do
      assert Value.preview(:ok) == atom(":ok")
      assert Value.preview(String) == atom("String")

      assert Value.preview({:ok, 1}) == %{
               kind: "tuple",
               size: 2,
               items: [atom(":ok"), number("1")]
             }
    end

    test "should show a struct as an object named after its module, with its own text when Elixir has one" do
      assert Value.preview(1..3) == %{
               kind: "object",
               typeName: "Range",
               size: 3,
               repr: "1..3",
               properties: [
                 %{key: "first", value: number("1")},
                 %{key: "last", value: number("3")},
                 %{key: "step", value: number("1")}
               ]
             }

      assert %{kind: "object", typeName: "BeamRunner.ValueTest.Point", size: 2} =
               point = Value.preview(%Point{x: 1, y: 2})

      refute Map.has_key?(point, :repr)
    end

    # The VM orders a small map's atom keys by when the atoms were made, which
    # differs between VMs: a tab's values would change order after a restart.
    test "should take a small map's entries in key order and a struct's fields in the order they are defined" do
      suffix = System.unique_integer([:positive])
      made_first = String.to_atom("z#{suffix}")
      made_second = String.to_atom("a#{suffix}")

      assert %{entries: [%{key: %{text: first}}, %{key: %{text: second}}]} =
               Value.preview(%{made_first => 1, made_second => 2})

      assert [first, second] == [inspect(made_second), inspect(made_first)]

      assert %{properties: properties} = Value.preview(URI.parse("https://example.com"))

      assert Enum.map(properties, & &1.key) ==
               ~w(scheme authority userinfo host port path query fragment)
    end

    test "should give a struct with its own Inspect from a file its text" do
      # Tab code's Inspect never runs: the test build consolidates Inspect, so
      # run_contract_test checks that against the runner's own VM.
      assert %{repr: "#Box<1>"} = Value.preview(%Box{inside: 1})
    end

    test "should show a binary that is not UTF-8 as its bytes" do
      assert Value.preview(<<255, 0>>) == %{
               kind: "bytes",
               byteLength: 2,
               items: [number("255"), number("0")]
             }

      assert Value.preview(<<1::3>>) == %{kind: "opaque", typeName: "Bitstring(3 bits)"}
    end

    test "should show an improper list with its tail as the last item" do
      assert Value.preview([1 | 2]) == %{
               kind: "array",
               typeName: "ImproperList",
               length: 2,
               items: [number("1"), number("2")]
             }
    end

    test "should tell keyword lists and printable charlists from other lists" do
      assert %{kind: "array", length: 1, hint: "keyword", items: [%{kind: "tuple"}]} =
               Value.preview(a: 1)

      assert Value.preview(~c"hi") == %{
               kind: "array",
               length: 2,
               hint: "charlist",
               items: [number("104"), number("105")]
             }

      refute Map.has_key?(Value.preview([1, 2]), :hint)
      refute Map.has_key?(Value.preview([]), :hint)
    end

    test "should show pids, references and ports by their text" do
      assert %{kind: "ref", typeName: "PID", text: "#PID<" <> _} = Value.preview(self())

      assert %{kind: "ref", typeName: "Reference", text: "#Reference<" <> _} =
               Value.preview(make_ref())

      port = Port.open({:spawn, "cat"}, [])
      assert %{kind: "ref", typeName: "Port", text: "#Port<" <> _} = Value.preview(port)
      Port.close(port)
    end
  end

  describe "preview limits" do
    test "should show 100 items of a long list with its full length" do
      assert %{kind: "array", length: 150, items: items} = Value.preview(Enum.to_list(1..150))
      assert length(items) == 100
    end

    test "should leave containers at depth 2 without children" do
      assert Value.preview([[[1]]]) == %{
               kind: "array",
               length: 1,
               items: [%{kind: "array", length: 1, items: [%{kind: "array", length: 1}]}]
             }
    end

    test "should take a map's entries in the same order every time" do
      map = Map.new(1..1000, &{&1, &1})
      assert Value.preview(map) == Value.preview(map)
      assert Value.map_entries(map, 0, 100) == Enum.take(Value.map_entries(map, 0, 200), 100)
    end
  end

  describe "big terms" do
    defp timed(term) do
      {us, node} = :timer.tc(fn -> Value.preview(term) end)
      {us / 1000, node}
    end

    test "should preview a list, a tuple and a map of a million in milliseconds" do
      list = Enum.to_list(1..1_000_000)

      for {name, term} <- [list: list, tuple: List.to_tuple(list), map: Map.new(list, &{&1, &1})] do
        {ms, node} = timed(term)
        IO.puts("[big] #{name} of 1e6: #{Float.round(ms, 1)} ms")
        assert ms < 200, "#{name} took #{ms} ms"
        assert length(node[:items] || node[:entries]) == 100
      end
    end

    test "should preview a 100 MB string by its first bytes, with its length in bytes" do
      {ms, node} = timed(:binary.copy("ё", 50_000_000))
      IO.puts("[big] 100 MB string: #{Float.round(ms, 1)} ms")
      assert %{kind: "string", byteLength: 100_000_000, value: value} = node
      refute Map.has_key?(node, :length)
      assert String.length(value) == 10_000
      assert ms < 100
    end

    test "should preview 100 MB of bytes that are not UTF-8 as bytes" do
      {ms, node} = timed(:binary.copy(<<255>>, 100_000_000))
      assert %{kind: "bytes", byteLength: 100_000_000} = node
      assert ms < 100
    end
  end
end
