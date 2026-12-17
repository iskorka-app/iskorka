defmodule BeamRunner.RunContractTest do
  # `run` as any client sees it, against a real runner VM: values
  # by line, errors, warnings, clean runs. One VM for the module: its runs go
  # one after another, which also checks that runs do not see each other.
  use ExUnit.Case, async: true

  alias BeamRunner.Test.Session

  # The first run waits for the runner's warm-up; the tests here time runs
  # of a warm runner (run_start_test.exs covers the first run).
  setup_all do
    session = Session.start()
    {:ok, _} = Session.run(session, "warm", ":ok").result
    {:ok, session: session}
  end

  defp lines(run), do: Enum.map(run.entries, &{&1["line"], &1["value"]})
  defp number(text), do: %{"kind" => "number", "value" => text}
  defp atom(text), do: %{"kind" => "atom", "text" => text}
  defp string(text), do: %{"kind" => "string", "value" => text}

  describe "values by line" do
    test "should stream entries with lines and complete the run", %{session: session} do
      run = Session.run(session, "basic", "1 + 2")
      assert {:ok, %{"status" => "completed", "durationMs" => duration}} = run.result
      assert is_integer(duration)
      assert run.entries == [%{"line" => 1, "source" => "auto-log", "value" => number("3")}]
      assert run.errors == []
    end

    # The auto-log rules (`BeamRunner.Instrument`), each case run for real.
    for {name, code, expected} <- [
          {"a match is not logged, a bare expression is", "x = 5\nx", [{2, {:number, "5"}}]},
          {"a multi-line pipeline is logged on its last line",
           "[1, 2, 3]\n|> Enum.map(&(&1 * 2))\n|> Enum.sum()", [{3, {:number, "12"}}]},
          {"a do block is logged on its end line", "if true do\n  :yes\nend",
           [{3, {:atom, ":yes"}}]},
          {"literals each get their own line", "1\n:two\n\"three\"",
           [{1, {:number, "1"}}, {2, {:atom, ":two"}}, {3, {:string, "three"}}]},
          {"the last expression without a newline is logged", "x = 2\nx * 21",
           [{2, {:number, "42"}}]},
          {"a for comprehension shows its list", "for x <- 1..2, do: x * 2",
           [{1, {:list, ["2", "4"]}}]},
          {"Enum.each shows :ok", "Enum.each(1..2, fn _ -> :ok end)", [{1, {:atom, ":ok"}}]},
          {"a top-level output call is not logged", "IO.write(\"\")\n:done",
           [{2, {:atom, ":done"}}]}
        ] do
      @tag code: code, expected: expected
      test "should log as in the table: #{name}", %{
        session: session,
        code: code,
        expected: expected
      } do
        run = Session.run(session, "table-#{System.unique_integer([:positive])}", code)
        assert {:ok, %{"status" => "completed"}} = run.result

        expected =
          for {line, {kind, value}} <- expected do
            node =
              case kind do
                :number ->
                  number(value)

                :atom ->
                  atom(value)

                :string ->
                  string(value)

                :list ->
                  %{
                    "kind" => "array",
                    "length" => length(value),
                    "items" => Enum.map(value, &number/1)
                  }
              end

            {line, node}
          end

        assert lines(run) == expected
      end
    end

    test "should keep aliases and imports for the code after them, defmodule included", %{
      session: session
    } do
      code = """
      alias String, as: S
      import Enum, only: [sum: 1]
      defmodule Demo do
        def up(x), do: S.upcase(x)
      end
      {Demo.up("hi"), sum([1, 2])}
      """

      run = Session.run(session, "aliases", code)

      assert lines(run) == [
               {6, %{"kind" => "tuple", "size" => 2, "items" => [string("HI"), number("3")]}}
             ]
    end

    # A preview never runs user code, as in the JS engine.
    test "should not call the tab's message/1 or Inspect while taking a preview", %{
      session: session
    } do
      code = """
      defmodule MyError do
        defexception [:reason]
        def message(_), do: raise("message/1 called")
      end
      defmodule Secret do
        defstruct [:x]
      end
      defimpl Inspect, for: Secret do
        # Printing, not raising: the preview rescues what Inspect raises, so a call would go unseen.
        def inspect(_, _) do
          IO.puts("Inspect called")
          "secret"
        end
      end
      # struct/2, not %Secret{}: a struct literal in the snippet that defines
      # the struct is a CompileError in Elixir 1.20, as in `elixir file.exs`.
      # Box (test/support) has its own Inspect from a file, as a dependency's
      # struct would: it gets a repr only when it holds none of the tab's structs.
      secret = struct(Secret, x: 1)
      {struct(MyError, reason: 1), secret, %BeamRunner.Test.Box{inside: [%{nested: secret}]}, %BeamRunner.Test.Box{inside: 1}}
      """

      run = Session.run(session, "no-user-code", code)
      assert {:ok, %{"status" => "completed"}} = run.result

      assert [%{"value" => %{"items" => [error, secret, box_with_secret, box]}}] = run.entries
      assert error == %{"kind" => "error", "name" => "MyError", "message" => ""}

      assert %{"kind" => "object", "typeName" => "Secret", "properties" => [%{"key" => "x"}]} =
               secret

      refute Map.has_key?(secret, "repr")
      refute Map.has_key?(box_with_secret, "repr")
      assert %{"repr" => "#Box<1>"} = box
    end

    test "should send entries while the run is still going", %{session: session} do
      id =
        Session.start_request(session, "run", %{
          runId: "stream",
          code: "1\nProcess.sleep(1_000)\n2"
        })

      assert %{
               "method" => "run/entries",
               "params" => %{"runId" => "stream", "entries" => [%{"line" => 1}]}
             } = Session.next_message(session)

      entry_at = System.monotonic_time(:millisecond)
      assert {:ok, %{"status" => "completed"}} = Session.await(session, id)
      # Line 1's entry came well before the 1 s sleep was over, not with the
      # answer. The margin is wide: a loaded 2-core CI runner delayed a batch
      # by 170 ms once (run 45386390056).
      assert System.monotonic_time(:millisecond) - entry_at >= 500
      assert lines(Session.take_run(session, "stream")) == [{2, atom(":ok")}, {3, number("2")}]
    end
  end

  describe "Elixir's own applications" do
    # As the `elixir` command has them: packages count on EEx and ExUnit
    # (Req has a test helper on ExUnit; templates are EEx).
    test "should have EEx, ExUnit and IEx in the code path", %{session: session} do
      run =
        Session.run(
          session,
          "own-apps",
          ~s|EEx.eval_string("<%= 1 + 1 %>")\nCode.ensure_loaded?(ExUnit.Callbacks)\nCode.ensure_loaded?(IEx)|
        )

      yes = %{"kind" => "boolean", "value" => true}
      assert lines(run) == [{1, string("2")}, {2, yes}, {3, yes}]
    end
  end

  describe "errors" do
    test "should report a syntax error with its UTF-16 column and run nothing", %{
      session: session
    } do
      run = Session.run(session, "syntax", "1 + 1\n\"ё😀\" <> )")
      assert {:ok, %{"status" => "failed"}} = run.result
      assert [%{"kind" => "syntax", "line" => 2, "column" => 9}] = run.errors
      assert run.entries == []
    end

    test "should report a compile error before anything ran as syntax", %{session: session} do
      run = Session.run(session, "undefined-variable", "IO.write(\"\")\nnope + 1")
      assert {:ok, %{"status" => "failed"}} = run.result

      assert [
               %{
                 "kind" => "syntax",
                 "name" => "CompileError",
                 "line" => 2,
                 "column" => 0,
                 "message" => message
               }
             ] = run.errors

      assert message =~ "undefined variable \"nope\""
      assert run.entries == []
    end

    test "should report a compile error in a defmodule after earlier code ran as runtime", %{
      session: session
    } do
      run =
        Session.run(
          session,
          "late-compile-error",
          "1 + 1\ndefmodule Broken do\n  def f, do: nope\nend"
        )

      assert {:ok, %{"status" => "failed"}} = run.result
      assert lines(run) == [{1, number("2")}]
      assert [%{"kind" => "runtime", "name" => "CompileError", "line" => 3}] = run.errors
    end

    test "should report an exception with the line of the tab frame", %{session: session} do
      code = "defmodule Boom do\n  def go(x), do: 1 / x\nend\nBoom.go(0)"
      run = Session.run(session, "arithmetic", code)
      assert {:ok, %{"status" => "failed"}} = run.result

      assert [
               %{
                 "kind" => "runtime",
                 "name" => "ArithmeticError",
                 "line" => 2,
                 "message" => "bad argument in arithmetic expression",
                 "stack" => stack
               }
             ] =
               run.errors

      assert stack =~ "tab.exs:2"
      refute stack =~ "BeamRunner"
    end

    test "should report raise, throw and exit", %{session: session} do
      assert [%{"name" => "RuntimeError", "message" => "boom", "line" => 2}] =
               Session.run(session, "raise", ":ok\nraise \"boom\"").errors

      assert [%{"name" => "throw", "message" => ":up", "line" => 1}] =
               Session.run(session, "throw", "throw :up").errors

      assert [%{"name" => "exit", "line" => 1}] =
               Session.run(session, "exit", "exit(:bye)").errors
    end
  end

  describe "warnings" do
    # The type check runs after the answer; one notification,
    # also empty, tells a client it is done.
    test "should send one run/diagnostics per completed or failed run, also an empty one, and none for a stopped run",
         %{session: session} do
      count = fn run_id ->
        Enum.count(
          Session.unsolicited(session),
          &match?(%{"method" => "run/diagnostics", "params" => %{"runId" => ^run_id}}, &1)
        )
      end

      quiet = Session.run(session, "quiet", ":ok")
      assert {:ok, %{"status" => "completed"}} = quiet.result
      assert quiet.diagnostics == []

      failed = Session.run(session, "failed", "x = 5\nraise \"boom\"")
      assert {:ok, %{"status" => "failed"}} = failed.result

      stopped =
        Session.start_request(session, "run", %{
          runId: "stopped",
          code: "Process.sleep(:infinity)"
        })

      Process.sleep(100)
      Session.notify(session, "$/cancelRequest", %{id: stopped})
      assert {:ok, %{"status" => "stopped"}} = Session.await(session, stopped)
      assert {:ok, %{"status" => "completed"}} = Session.run(session, "after", ":ok").result
      assert count.("stopped") == 0
    end

    test "should send undefined calls and type errors on their lines, without an unused top-level variable",
         %{session: session} do
      run = Session.run(session, "warnings", "x = 5\nFoo.bar()\nString.upcase(42)\n:ok")
      assert {:ok, %{"status" => "failed"}} = run.result
      by_line = Map.new(run.diagnostics, &{&1["line"], &1["message"]})
      assert by_line[2] =~ "Foo.bar/0 is undefined"

      # Type errors come from the type checker of Elixir 1.20 and newer.
      if Version.match?(System.version(), ">= 1.20.0") do
        assert by_line[3] =~ "incompatible types given to String.upcase/1"
      end

      refute Map.has_key?(by_line, 1)
      # 0.4: the compiler's, as warnings, with the UTF-16 column where Elixir gives one.
      assert Enum.all?(
               run.diagnostics,
               &match?(%{"source" => "compiler", "severity" => "warning"}, &1)
             )

      assert %{"column" => 4} = Enum.find(run.diagnostics, &(&1["line"] == 2))
    end

    test "should keep an unused variable inside a function", %{session: session} do
      code = "defmodule Quiet do\n  def f do\n    y = 1\n    :ok\n  end\nend\nQuiet.f()"
      run = Session.run(session, "unused-in-def", code)
      assert [%{"line" => 3, "message" => "variable \"y\" is unused" <> _}] = run.diagnostics
    end
  end

  describe "clean runs" do
    test "should not let a run see the variables and modules of the run before", %{
      session: session
    } do
      assert {:ok, %{"status" => "completed"}} =
               Session.run(session, "defines", "defmodule Kept do\n  def v, do: 1\nend\nkept = 1").result

      assert [%{"name" => "UndefinedFunctionError"}] =
               Session.run(session, "module-gone", "Kept.v()").errors

      assert [%{"kind" => "syntax", "message" => message}] =
               Session.run(session, "variable-gone", "kept").errors

      assert message =~ "undefined variable \"kept\""
    end

    test "should define a module again without a redefinition warning", %{session: session} do
      code = "defmodule Again do\n  def v, do: 1\nend\nAgain.v()"
      Session.run(session, "again-1", code)
      run = Session.run(session, "again-2", code)
      assert lines(run) == [{4, number("1")}]
      assert run.diagnostics == []
    end
  end

  describe "requests" do
    test "should refuse a run without runId and code", %{session: session} do
      assert {:error, %{"code" => -32602}} = Session.request(session, "run", %{runId: "x"})
    end

    test "should supersede a running run with the next one", %{session: session} do
      id =
        Session.start_request(session, "run", %{
          runId: "long",
          code: "Process.sleep(5_000)\n:late"
        })

      Process.sleep(100)
      assert {:ok, %{"status" => "completed"}} = Session.run(session, "next", "1").result
      assert {:ok, %{"status" => "superseded"}} = Session.await(session, id)
      assert Session.take_run(session, "long").entries == []
    end
  end
end
