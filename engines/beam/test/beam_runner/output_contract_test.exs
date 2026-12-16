defmodule BeamRunner.OutputContractTest do
  # Output of a run as entries, against a real runner VM: IO,
  # IO.inspect and dbg as value trees, Logger, library output without a line,
  # limits with running totals of dropped entries, memory under a stream.
  use ExUnit.Case, async: true

  alias BeamRunner.Test.Session

  setup_all do
    session = Session.start()
    {:ok, _} = Session.run(session, "warm", ":ok").result
    {:ok, session: session}
  end

  defp run(session, code),
    do: Session.run(session, "out-#{System.unique_integer([:positive])}", code)

  defp string(text), do: %{"kind" => "string", "value" => text}
  defp number(text), do: %{"kind" => "number", "value" => text}

  defp consoles(run) do
    for %{"source" => "console"} = entry <- run.entries,
        do: {entry["line"], entry["level"], entry["args"]}
  end

  # Entries of terms the code asked to show: the printed part (a label, dbg's
  # code) in args, the term in value, so a client can tell "hi" from hi.
  defp inspected(run) do
    for %{"source" => "console", "value" => value} = entry <- run.entries,
        do: {entry["line"], entry["level"], Map.get(entry, "args", []), value}
  end

  describe "IO" do
    test "should make IO.puts and IO.write console entries on their lines", %{session: session} do
      run =
        run(session, "IO.puts(\"hello\")\nIO.write(\"no newline\")\n:io.format(\"~p~n\", [42])")

      assert consoles(run) == [
               {1, "log", [string("hello")]},
               {2, "log", [string("no newline")]},
               {3, "log", [string("42")]}
             ]
    end

    # Concurrent writers keep their lines. It also guards, though only
    # sometimes, the race once seen in a full suite run: the collector read
    # the writer's line after replying, when the writer could already have
    # left the output call. The window is a few instructions wide, so no test
    # opens it every time; the order in Collector is what fixes it.
    test "should give each of many concurrent writers its line", %{session: session} do
      code = """
      writers = for _ <- 1..8, do: Task.async(fn -> Enum.each(1..120, fn i -> IO.puts(i) end) end)
      Enum.each(writers, &Task.await/1)
      """

      run = run(session, code)
      lines = for %{"source" => "console", "line" => line} <- run.entries, uniq: true, do: line
      assert lines == [1]
    end

    test "should give standard error the level error", %{session: session} do
      run =
        run(
          session,
          "IO.puts(:stderr, \"careful\")\n:io.format(:standard_error, \"~s\", [\"x\"])"
        )

      assert consoles(run) == [{1, "error", [string("careful")]}, {2, "error", [string("x")]}]
    end

    test "should keep the line of a call in tail position of a def and of a capture", %{
      session: session
    } do
      code = """
      defmodule Greeter do
        def hi(name), do: IO.puts("hi " <> name)
      end
      Greeter.hi("a")
      Enum.each([1, 2], &IO.puts/1)
      """

      assert consoles(run(session, code)) == [
               {2, "log", [string("hi a")]},
               {5, "log", [string("1")]},
               {5, "log", [string("2")]}
             ]
    end

    test "should give output a library makes on its own no line", %{session: session} do
      assert [{nil, "log", [%{"kind" => "string"}]}] = consoles(run(session, ":c.pwd()"))
    end

    test "should bring output written to :user into the run, without a line", %{session: session} do
      assert consoles(run(session, ":io.format(:user, \"via user~n\", [])")) == [
               {nil, "log", [string("via user")]}
             ]
    end

    test "should still write to a file device", %{session: session} do
      code =
        "{:ok, file} = StringIO.open(\"\")\nIO.write(file, \"to the device\")\nStringIO.contents(file)"

      run = run(session, code)
      assert consoles(run) == []

      assert [%{"line" => 3, "value" => %{"items" => items}}] = run.entries
      assert items == [string(""), string("to the device")]
    end
  end

  describe "values" do
    test "should show IO.inspect as a value tree with its label, returning the value", %{
      session: session
    } do
      code = "[1, 2]\n|> IO.inspect(label: \"before\")\n|> Enum.map(&(&1 * 10))\n|> IO.inspect()"
      run = run(session, code)

      assert inspected(run) == [
               {2, "log", [string("before:")],
                %{"kind" => "array", "length" => 2, "items" => [number("1"), number("2")]}},
               {4, "log", [],
                %{"kind" => "array", "length" => 2, "items" => [number("10"), number("20")]}}
             ]

      assert Enum.all?(run.entries, &(&1["source"] == "console")),
             "a top-level IO.inspect is not auto-logged"
    end

    test "should show dbg as its code and value at level debug", %{session: session} do
      assert inspected(run(session, "x = 2\ndbg(x * 21)")) == [
               {2, "debug", [string("x * 21 #=>")], number("42")}
             ]
    end

    test "should show each step of a piped dbg on the step's line, as Elixir lists them",
         %{session: session} do
      code =
        "x = 5\nx\n|> Kernel.*(2)\n|> Kernel.+(1)\n|> dbg()\n" <>
          "2 |> Kernel.*(3) |> dbg()\n" <>
          "7\n|> Kernel.-(1)\n|> dbg()"

      # A literal at the start is the code itself: it is not shown.
      assert inspected(run(session, code)) == [
               {2, "debug", [string("x #=>")], number("5")},
               {3, "debug", [string("|> Kernel.*(2) #=>")], number("10")},
               {4, "debug", [string("|> Kernel.+(1) #=>")], number("11")},
               {6, "debug", [string("|> Kernel.*(3) #=>")], number("6")},
               {8, "debug", [string("|> Kernel.-(1) #=>")], number("6")}
             ]
    end

    test "should turn :erlang.display into an entry instead of a write to fd 1", %{
      session: session
    } do
      assert inspected(run(session, ":erlang.display(:shown)")) == [
               {1, "log", [], %{"kind" => "atom", "text" => ":shown"}}
             ]
    end

    test "should keep a string IO.inspect shows apart from one IO.puts prints", %{
      session: session
    } do
      run = run(session, "IO.inspect(\"hi\")\nIO.puts(\"hi\")")
      assert inspected(run) == [{1, "log", [], string("hi")}]
      assert consoles(run) == [{1, "log", nil}, {2, "log", [string("hi")]}]
    end
  end

  describe "Logger" do
    test "should make Logger calls entries with their level and line", %{session: session} do
      code = """
      require Logger
      Logger.info("top level")
      defmodule Logs do
        require Logger
        def warn, do: Logger.warning("in a function")
      end
      Logs.warn()
      """

      run = run(session, code)

      assert consoles(run) == [
               {2, "info", [string("top level")]},
               {5, "warn", [string("in a function")]}
             ]
    end

    test "should report a crashed run process as an error entry without a line", %{
      session: session
    } do
      run =
        run(
          session,
          "pid = spawn(fn -> raise \"crash in spawned\" end)\nref = Process.monitor(pid)\nreceive do: ({:DOWN, ^ref, _, _, _} -> :ok)"
        )

      assert [{nil, "error", [%{"value" => text}]}] = consoles(run)
      assert text =~ "crash in spawned"
    end
  end

  describe "limits" do
    test "should keep 1000 entries of a line and count the rest", %{session: session} do
      run = run(session, "for i <- 1..1500, do: IO.puts(i)")
      console = for %{"source" => "console"} = entry <- run.entries, do: entry
      assert length(console) == 1000
      assert List.last(run.dropped) == [%{"line" => 1, "count" => 500}]
    end

    test "should keep at most 10 000 entries of a run", %{session: session} do
      # 11 lines × (1000 console entries + 1 auto-log of :ok) = 11 011 entries.
      code = Enum.map_join(1..11, "\n", fn _ -> "Enum.each(1..1000, &IO.puts/1)" end)
      run = run(session, code)
      assert length(run.entries) == 10_000
      # Running totals: the last count seen for each line is its total.
      totals =
        for dropped <- run.dropped,
            %{"line" => line, "count" => count} <- dropped,
            into: %{},
            do: {line, count}

      assert Enum.sum(Map.values(totals)) == 1011
    end

    @tag timeout: 120_000
    test "should stream a million lines without growing the runner's memory", %{session: session} do
      rss_before = Session.rss_mib(session)
      started = System.monotonic_time(:millisecond)
      # Memory is what this checks; a loaded 2-core CI runner needs more than the usual 5 s.
      run = Session.run(session, "million", "Enum.each(1..1_000_000, &IO.puts/1)", %{}, 60_000)
      ms = System.monotonic_time(:millisecond) - started
      growth = Session.rss_mib(session) - rss_before
      IO.puts("[stream] 1e6 IO.puts: #{ms} ms, runner RSS #{Float.round(growth, 1)} MiB more")
      assert {:ok, %{"status" => "completed"}} = run.result
      assert length(run.entries) == 1001
      assert growth < 64
    end
  end
end
