defmodule BeamRunner.MagicContractTest do
  # `#?` comments and logpoints, against a real runner VM.
  use ExUnit.Case, async: true

  alias BeamRunner.Test.Session

  setup_all do
    session = Session.start()
    {:ok, _} = Session.run(session, "warm", ":ok").result
    {:ok, session: session}
  end

  defp run(session, code, logpoints \\ []),
    do:
      Session.run(session, "magic-#{System.unique_integer([:positive])}", code, %{
        logpoints: logpoints
      })

  defp shown(run, source \\ "magic-comment"),
    do:
      for(
        %{"source" => ^source, "line" => line, "value" => value} <- run.entries,
        do: {line, plain(value)}
      )

  # Values in a short form for the assertions.
  defp plain(%{"kind" => "number", "value" => value}), do: String.to_integer(value)
  defp plain(%{"kind" => "atom", "text" => text}), do: text
  defp plain(%{"kind" => "boolean", "value" => value}), do: value
  defp plain(%{"kind" => "array", "items" => items}), do: Enum.map(items, &plain/1)

  defp plain(%{"kind" => "map", "entries" => entries}),
    do: Map.new(entries, &{plain(&1["key"]), plain(&1["value"])})

  defp plain(%{"kind" => "error", "name" => name}), do: {:error, name}

  test "should show a line inside a fn once per call", %{session: session} do
    run = run(session, "Enum.map([1, 2, 3], fn x ->\n  x * 2 #?\nend)")
    assert shown(run) == [{2, 2}, {2, 4}, {2, 6}]
  end

  test "should show a pipeline step on its line, and the whole pipeline is still auto-logged", %{
    session: session
  } do
    run = run(session, "[1, 2, 3]\n|> Enum.map(&(&1 * 2)) #?\n|> Enum.sum()")
    assert shown(run) == [{2, [2, 4, 6]}]
    assert shown(run, "auto-log") == [{3, 12}]
  end

  test "should show the value a match binds", %{session: session} do
    run = run(session, "x = Enum.sum([1, 2]) #?\nx + 1")
    assert shown(run) == [{1, 3}]
    assert shown(run, "auto-log") == [{2, 4}]
  end

  test "should not auto-log a top-level expression a #? shows", %{session: session} do
    run = run(session, "1 + 2 #?")
    assert shown(run) == [{1, 3}]
    assert shown(run, "auto-log") == []
  end

  test "should show the whole call when its fn ends on the line", %{session: session} do
    assert shown(run(session, "Enum.map([1, 2], fn x -> x * 10 end) #?")) == [{1, [10, 20]}]
  end

  test "should show an expression of $, and its error without stopping the run", %{
    session: session
  } do
    run =
      run(
        session,
        "users = [%{name: \"a\"}, %{name: \"b\"}] #? Enum.map($, & &1.name)\nlength(users) #? $ / 0\n:after"
      )

    assert {:ok, %{"status" => "completed"}} = run.result

    assert [{1, %{"items" => [%{"value" => "a"}, %{"value" => "b"}]}}, {2, error}] =
             for(
               %{"source" => "magic-comment", "line" => l, "value" => v} <- run.entries,
               do: {l, v}
             )

    assert %{"kind" => "error", "name" => "ArithmeticError"} = error
    assert shown(run, "auto-log") == [{3, ":after"}]
  end

  test "should show the condition of an if", %{session: session} do
    assert shown(run(session, "if 2 > 1 do #?\n  :yes\nend")) == [{1, true}]
  end

  test "should show a for's variables at each iteration, several as a map", %{session: session} do
    assert shown(run(session, "for x <- [1, 2] do #?\n  x\nend")) == [{1, 1}, {1, 2}]

    assert shown(run(session, "for x <- [1], y <- [:a, :b] do #?\n  {x, y}\nend")) == [
             {1, %{":x" => 1, ":y" => ":a"}},
             {1, %{":x" => 1, ":y" => ":b"}}
           ]
  end

  test "should send diagnostics for lines with nothing to show", %{session: session} do
    run = run(session, "alias String #?\n\n:ok", [2])
    assert Enum.map(run.diagnostics, & &1["line"]) == [1, 2]

    assert Enum.all?(
             run.diagnostics,
             &match?(%{"source" => "instrumentation", "severity" => "warning"}, &1)
           )
  end

  # As "error messages of probed code" in the JS engine's contract: a probe
  # around an expression shows up neither in the message nor in the stack.
  describe "errors of probed code" do
    for {name, code, error_name, message} <- [
          {"a value that is not a function", "f = 5 #?\nf.()", "BadFunctionError",
           "expected a function, got: 5"},
          {"an enumerable that is not one", "n = 5\nEnum.map(n, & &1) #?",
           "Protocol.UndefinedError", "protocol Enumerable not implemented for"},
          {"a logpoint's line", "m = %{}\nm.name", "KeyError", "key :name not found"}
        ] do
      @tag code: code, error_name: error_name, message: message
      test "should name the code, not the probe, for #{name}", %{
        session: session,
        code: code,
        error_name: error_name,
        message: message
      } do
        run = run(session, code, [2])

        assert [%{"name" => ^error_name, "line" => 2, "message" => text, "stack" => stack}] =
                 run.errors

        assert text =~ message
        refute text =~ "BeamRunner"
        refute stack =~ "BeamRunner"
      end
    end
  end

  describe "logpoints" do
    test "should show a logpoint line each time it runs", %{session: session} do
      run = run(session, "Enum.each(1..3, fn i ->\n  i * i\nend)", [2])
      assert shown(run, "logpoint") == [{2, 1}, {2, 4}, {2, 9}]
    end

    test "should show the value a logpoint's match binds", %{session: session} do
      assert shown(run(session, "x = 5\nx", [1]), "logpoint") == [{1, 5}]
    end

    test "should let a #? win over a logpoint on the same line", %{session: session} do
      run = run(session, "10 #? $ + 1", [1])
      assert shown(run) == [{1, 11}]
      assert shown(run, "logpoint") == []
    end
  end
end
