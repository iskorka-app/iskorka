defmodule BeamRunner.GleamContractTest do
  # Gleam on the BEAM: `gleam/run` against real runner VMs. The
  # modules are compiler-wasm 1.18.1's Erlang of small Gleam tabs, with the
  # probe declared as the host declares it (`@external(erlang,
  # "iskorka_probe", "at")`) and the module's `echo` routed to the probe
  # as the host routes it; the Gleam source is above each one.
  use ExUnit.Case, async: true

  alias BeamRunner.Test.Session

  defp warm_session do
    session = Session.start()
    {:ok, _} = Session.run(session, "warm", ":ok").result
    session
  end

  defp plan(statements, opts \\ []) do
    %{
      labels: Keyword.get(opts, :labels, %{}),
      statements: for({id, line} <- statements, do: %{probeId: id, line: line}),
      shown:
        for(
          {id, line, source} <- Keyword.get(opts, :shown, []),
          do: %{probeId: id, line: line, source: source}
        ),
      echoes:
        for(
          {module_line, line} <- Keyword.get(opts, :echoes, []),
          do: %{moduleLine: module_line, line: line}
        ),
      sourceLines: Keyword.get(opts, :source_lines, []),
      codePaths: Keyword.get(opts, :code_paths, [])
    }
  end

  # An installed package as the native gleam builds it: its modules in an ebin.
  defp package_ebin(module, source) do
    ebin =
      Path.join(
        System.tmp_dir!(),
        "iskorka-gleam-package-#{System.unique_integer([:positive])}/ebin"
      )

    File.mkdir_p!(ebin)
    {:ok, tokens, _} = :erl_scan.string(String.to_charlist(source))
    forms = for form <- split_forms(tokens), do: elem(:erl_parse.parse_form(form), 1)
    {:ok, ^module, beam} = :compile.forms(forms, [:binary])
    File.write!(Path.join(ebin, "#{module}.beam"), beam)
    on_exit(fn -> File.rm_rf!(Path.dirname(ebin)) end)
    ebin
  end

  defp split_forms(tokens) do
    {forms, []} =
      Enum.reduce(tokens, {[], []}, fn
        {:dot, _} = dot, {forms, current} -> {[Enum.reverse([dot | current]) | forms], []}
        token, {forms, current} -> {forms, [token | current]}
      end)

    Enum.reverse(forms)
  end

  # Gleam's values as the compiler writes them in Erlang: `User("Ann", 31)`,
  # `[72, 105]`, `dict.from_list([#("a", 1)])`, `set.from_list([1, 2])`,
  # `Ok(1.0)`, `Nil`, `None`, `fn(a, b) { a + b }`, `<<1, 2:size(3)>>`,
  # `HTTPError(404)` (a type no plan names), then what Gleam code gets from
  # Erlang: an Elixir module tuple, a pid, `#(1, True)`, bytes, `Dup(1)`,
  # `Pair(1, right: 2)`, `1.0e10`.
  @gleam_values ~S"""
  -module(main).
  -export([main/0]).

  main() ->
      (iskorka_probe:at(1))({user, ~"Ann", 31}),
      (iskorka_probe:at(2))([72, 105]),
      (iskorka_probe:at(3))(#{~"a" => 1}),
      (iskorka_probe:at(4))({set, #{1 => [], 2 => []}}),
      (iskorka_probe:at(5))({ok, 1.0}),
      (iskorka_probe:at(6))(nil),
      (iskorka_probe:at(7))(none),
      (iskorka_probe:at(8))(fun(A, B) -> A + B end),
      (iskorka_probe:at(9))(<<1, 2:3>>),
      (iskorka_probe:at(10))({h_t_t_p_error, 404}),
      (iskorka_probe:at(11))({'Elixir.Foo', 1}),
      (iskorka_probe:at(12))(self()),
      (iskorka_probe:at(13))({1, true}),
      (iskorka_probe:at(14))(<<255, 0>>),
      (iskorka_probe:at(15))({dup, 1}),
      (iskorka_probe:at(16))({pair, 1, 2}),
      (iskorka_probe:at(17))(1.0e10).
  """

  # `[[User("Ann", 31)]]` and `list.range(0, 149)`.
  @gleam_nested ~S"""
  -module(main).
  -export([main/0]).

  main() ->
      (iskorka_probe:at(1))([[{user, ~"Ann", 31}]]),
      (iskorka_probe:at(2))(lists:seq(0, 149)).
  """

  defp texts(entries),
    do: for(%{"source" => "console", "args" => [%{"value" => text}]} <- entries, do: text)

  # import gleam/io
  # import gleam/list
  #
  # pub fn main() {
  #   iskorka_at(1)(io.println("hello"))
  #   let doubled = iskorka_at(2)(list.map([1, 2, 3], fn(x) { x * 2 }))
  #   iskorka_at(3)(echo doubled as "doubled")
  #   iskorka_at(4)(list.length(doubled))
  # }
  @values ~S"""
  -module(main).
  -compile([no_auto_import, nowarn_ignored, nowarn_unused_vars, nowarn_unused_function, nowarn_nomatch, inline]).
  -export([main/0]).

  -file("src/main.gleam", 7).
  -spec main() -> integer().
  main() ->
      (iskorka_probe:at(1))(gleam_stdlib:println(~"hello")),
      Doubled = (iskorka_probe:at(2))(gleam@list:map([1, 2, 3], fun(X) ->
          X * 2
      end)),
      (iskorka_probe:at(3))(echo(Doubled, ~"doubled", ~"src/main.gleam", 10)),
      (iskorka_probe:at(4))(erlang:length(Doubled)).

  echo(Value, Message, _Filepath, Line) -> iskorka_probe:echo(Value, Message, Line).
  """

  # pub fn main() {
  #   iskorka_at(1)(Nil)
  #   let assert Ok(x) = iskorka_at(2)(Error("no"))
  #   iskorka_at(3)(x)
  # }
  @let_assert ~S"""
  -module(main).
  -compile([no_auto_import, nowarn_ignored, nowarn_unused_vars, nowarn_unused_function, nowarn_nomatch, inline]).
  -export([main/0]).

  -file("src/main.gleam", 4).
  -spec main() -> any().
  main() ->
      (iskorka_probe:at(1))(nil),
      case (iskorka_probe:at(2))({error, ~"no"}) of
          {ok, X} ->
              (iskorka_probe:at(3))(X);

          _value ->
              erlang:error(#{
                  gleam_error => let_assert,
                  message => ~"Pattern match failed, no pattern matched the value.",
                  file => ~"src/main.gleam",
                  module => ~"main",
                  function => ~"main",
                  line => 6,
                  value => _value,
                  start => 130,
                  'end' => 179,
                  pattern_start => 141,
                  pattern_end => 146
              })
      end.
  """

  # @external(erlang, "erlang", "list_to_atom")
  # fn to_atom(chars: Int) -> Int
  #
  # pub fn main() {
  #   iskorka_at(1)(Nil)
  #   iskorka_at(2)(to_atom(1))
  # }
  @badarg ~S"""
  -module(main).
  -compile([no_auto_import, nowarn_ignored, nowarn_unused_vars, nowarn_unused_function, nowarn_nomatch, inline]).
  -export([main/0]).

  -file("src/main.gleam", 7).
  -spec main() -> integer().
  main() ->
      (iskorka_probe:at(1))(nil),
      (iskorka_probe:at(2))(erlang:list_to_atom(1)).
  """

  # import gleam/erlang/process
  # import gleam/io
  #
  # pub fn main() {
  #   let subject = iskorka_at(1)(process.new_subject())
  #   iskorka_at(2)(process.spawn(fn() {
  #     io.println("child")
  #     process.send(subject, 42)
  #   }))
  #   iskorka_at(3)(process.receive(subject, 1000))
  # }
  @processes ~S"""
  -module(main).
  -compile([no_auto_import, nowarn_ignored, nowarn_unused_vars, nowarn_unused_function, nowarn_nomatch, inline]).
  -export([main/0]).

  -file("src/main.gleam", 7).
  -spec main() -> {ok, integer()} | {error, nil}.
  main() ->
      Subject = (iskorka_probe:at(1))(gleam@erlang@process:new_subject()),
      (iskorka_probe:at(2))(proc_lib:spawn_link(fun() ->
          gleam_stdlib:println(~"child"),
          gleam@erlang@process:send(Subject, 42)
      end)),
      (iskorka_probe:at(3))(gleam@erlang@process:'receive'(Subject, 1000)).
  """

  # import gleam/erlang/process
  #
  # pub fn main() {
  #   iskorka_at(1)(list_spawn(100))
  #   iskorka_at(2)(spin(0))
  # }
  #
  # fn list_spawn(n: Int) -> Nil {
  #   case n {
  #     0 -> Nil
  #     _ -> {
  #       process.spawn(fn() { process.sleep_forever() })
  #       list_spawn(n - 1)
  #     }
  #   }
  # }
  #
  # fn spin(n: Int) -> Int {
  #   spin(n + 1)
  # }
  @endless ~S"""
  -module(main).
  -compile([no_auto_import, nowarn_ignored, nowarn_unused_vars, nowarn_unused_function, nowarn_nomatch, inline]).
  -export([main/0]).

  -file("src/main.gleam", 21).
  -spec spin(integer()) -> integer().
  spin(N) ->
      spin(N + 1).

  -file("src/main.gleam", 11).
  -spec list_spawn(integer()) -> nil.
  list_spawn(N) ->
      case N of
          0 ->
              nil;

          _ ->
              proc_lib:spawn_link(fun() ->
                  gleam_erlang_ffi:sleep_forever()
              end),
              list_spawn(N - 1)
      end.

  -file("src/main.gleam", 6).
  -spec main() -> integer().
  main() ->
      (iskorka_probe:at(1))(list_spawn(100)),
      (iskorka_probe:at(2))(spin(0)).
  """

  defp process_count(session) do
    run =
      Session.run(
        session,
        "count-#{System.unique_integer([:positive])}",
        ":erlang.system_info(:process_count)"
      )

    [%{"value" => %{"value" => count}}] = run.entries
    String.to_integer(count)
  end

  defp values_plan,
    do:
      plan([{1, 1}, {2, 2}, {3, 3}, {4, 4}],
        shown: [{2, 2, "magic-comment"}, {4, 4, "auto-log"}],
        echoes: [{10, 3}]
      )

  describe "gleam/run" do
    test "should show values, output and echo on their lines" do
      run = Session.gleam_run(warm_session(), "values", @values, values_plan())

      assert {:ok, %{"status" => "completed"}} = run.result
      doubled = %{"kind" => "array", "length" => 3}

      assert [
               %{"line" => 1, "source" => "console", "args" => [%{"value" => "hello"}]},
               %{"line" => 2, "source" => "magic-comment", "value" => shown},
               %{
                 "line" => 3,
                 "source" => "console",
                 "args" => [%{"value" => "doubled"}],
                 "value" => echoed
               },
               %{"line" => 4, "source" => "auto-log", "value" => %{"value" => "3"}}
             ] = run.entries

      assert shown == echoed
      assert Map.take(shown, ["kind", "length"]) == doubled
      assert run.errors == [] and run.diagnostics == []
    end

    test "should report a failed let assert on its tab line with the value it got" do
      # Module lines 5–7 are tab lines 1–3.
      plan = plan([{1, 1}, {2, 2}, {3, 3}], source_lines: [nil, nil, nil, nil, 1, 2, 3])
      run = Session.gleam_run(warm_session(), "let-assert", @let_assert, plan)

      assert {:ok, %{"status" => "failed"}} = run.result

      assert [
               %{
                 "kind" => "runtime",
                 "name" => "let assert",
                 "line" => 2,
                 "message" =>
                   "Pattern match failed, no pattern matched the value.\nValue: Error(\"no\")"
               }
             ] = run.errors
    end

    test "should report an Erlang error on the top-level statement that ran, as gleam run names it" do
      run = Session.gleam_run(warm_session(), "badarg", @badarg, plan([{1, 1}, {2, 2}]))

      assert {:ok, %{"status" => "failed"}} = run.result

      assert [
               %{
                 "kind" => "runtime",
                 "name" => "Erlang error",
                 "line" => 2,
                 "message" => "An error occurred outside of Gleam.\nerlang:error(Badarg)"
               }
             ] = run.errors
    end

    test "should run processes of gleam_erlang and show what they print" do
      plan = plan([{1, 1}, {2, 2}, {3, 5}], shown: [{3, 5, "auto-log"}])
      run = Session.gleam_run(warm_session(), "processes", @processes, plan)

      assert {:ok, %{"status" => "completed"}} = run.result
      assert "child" in texts(run.entries)

      assert %{
               "kind" => "object",
               "typeName" => "Ok",
               "properties" => [%{"key" => "0", "value" => %{"value" => "42"}}]
             } = Enum.find_value(run.entries, &(&1["source"] == "auto-log" && &1["value"]))
    end

    test "should stop a busy run with its processes and run the next module right after" do
      session = warm_session()
      baseline = process_count(session)

      id =
        Session.start_request(session, "gleam/run", %{
          runId: "endless",
          module: @endless,
          plan: plan([{1, 1}, {2, 2}])
        })

      Process.sleep(200)
      Session.notify(session, "$/cancelRequest", %{id: id})
      assert {:ok, %{"status" => "stopped"}} = Session.await(session, id)

      next = Session.gleam_run(session, "after-stop", @values, values_plan())
      assert {:ok, %{"status" => "completed"}} = next.result
      assert length(next.entries) == 4
      assert process_count(session) <= baseline + 1
    end

    test "should load each run's module over the one before" do
      session = warm_session()
      first = Session.gleam_run(session, "first", @badarg, plan([{1, 1}, {2, 2}]))
      assert {:ok, %{"status" => "failed"}} = first.result

      second = Session.gleam_run(session, "second", @values, values_plan())
      assert {:ok, %{"status" => "completed"}} = second.result
      assert texts(second.entries) == ["hello", "doubled"]
    end

    test "should fail a run whose Erlang does not compile, without taking the runner down" do
      session = warm_session()
      run = Session.gleam_run(session, "broken", "-module(main).\nmain() -> ok", plan([]))

      assert {:ok, %{"status" => "failed"}} = run.result

      assert [%{"kind" => "syntax", "name" => "Erlang compile", "message" => message}] =
               run.errors

      assert message =~ "main.erl:2"
      assert {:ok, %{"status" => "completed"}} = Session.run(session, "after", "1").result
    end

    test "should write values as Gleam values, records with the labels of the plan" do
      plan =
        plan(Enum.map(1..17, &{&1, &1}),
          shown: Enum.map(1..17, &{&1, &1, "auto-log"}),
          labels: %{
            "user/3" => [%{"module" => "main", "variant" => "User", "labels" => ["name", "age"]}],
            "pair/3" => [%{"module" => "main", "variant" => "Pair", "labels" => [nil, "right"]}],
            "dup/2" => [
              %{"module" => "main", "variant" => "Dup", "labels" => ["a"]},
              %{"module" => "other", "variant" => "Dup", "labels" => ["b"]}
            ]
          }
        )

      run = Session.gleam_run(warm_session(), "gleam-values", @gleam_values, plan)
      assert {:ok, %{"status" => "completed"}} = run.result
      values = Map.new(run.entries, &{&1["line"], &1["value"]})
      number = fn text -> %{"kind" => "number", "value" => text} end

      assert values[1] == %{
               "kind" => "object",
               "typeName" => "User",
               "size" => 2,
               "properties" => [
                 %{"key" => "name", "value" => %{"kind" => "string", "value" => "Ann"}},
                 %{"key" => "age", "value" => number.("31")}
               ]
             }

      # A list of small integers is a list: Gleam has no charlists.
      assert values[2] == %{
               "kind" => "array",
               "length" => 2,
               "items" => [number.("72"), number.("105")]
             }

      assert values[3] == %{
               "kind" => "map",
               "typeName" => "Dict",
               "size" => 1,
               "entries" => [
                 %{"key" => %{"kind" => "string", "value" => "a"}, "value" => number.("1")}
               ]
             }

      assert values[4] == %{
               "kind" => "set",
               "typeName" => "Set",
               "size" => 2,
               "items" => [number.("1"), number.("2")]
             }

      assert values[5] == %{
               "kind" => "object",
               "typeName" => "Ok",
               "size" => 1,
               "properties" => [%{"key" => "0", "value" => number.("1.0")}]
             }

      assert values[6] == %{"kind" => "undefined"}
      assert values[7] == %{"kind" => "object", "typeName" => "None", "size" => 0}

      assert values[8] == %{
               "kind" => "object",
               "typeName" => "fn",
               "size" => 0,
               "repr" => "//fn(a, b) { ... }"
             }

      assert values[9] == %{
               "kind" => "object",
               "typeName" => "BitArray",
               "size" => 0,
               "repr" => "<<1, 2:size(3)>>"
             }

      # Not in a table, but a Gleam constructor could have made it: by position, named as Gleam names it.
      assert %{"typeName" => "HTTPError", "properties" => [%{"key" => "0"}]} = values[10]
      # No Gleam constructor makes this tag: a tuple, and the atom as Gleam writes one.
      assert %{"kind" => "tuple", "items" => [%{"repr" => ~s|atom.create("Elixir.Foo")|}, _]} =
               values[11]

      assert %{"kind" => "object", "typeName" => "Pid", "repr" => "//erl(<" <> _} = values[12]

      assert values[13] == %{
               "kind" => "tuple",
               "size" => 2,
               "items" => [number.("1"), %{"kind" => "boolean", "value" => true}]
             }

      assert values[14] == %{
               "kind" => "bytes",
               "byteLength" => 2,
               "items" => [number.("255"), number.("0")]
             }

      # Two modules' variants share the key and disagree on labels: by position.
      assert %{"typeName" => "Dup", "properties" => [%{"key" => "0"}]} = values[15]
      # An unlabelled field among labelled ones goes by its position.
      assert %{"properties" => [%{"key" => "0"}, %{"key" => "right"}]} = values[16]
      assert values[17] == %{"kind" => "number", "value" => "1.0e10"}
    end

    test "should expand a cut record by its labels and a cut list" do
      session = warm_session()

      plan =
        plan([{1, 1}, {2, 2}],
          shown: [{1, 1, "auto-log"}, {2, 2, "auto-log"}],
          labels: %{
            "user/3" => [%{"module" => "main", "variant" => "User", "labels" => ["name", "age"]}]
          }
        )

      run = Session.gleam_run(session, "expand", @gleam_nested, plan)
      assert {:ok, %{"status" => "completed"}} = run.result
      [deep, long] = Enum.map(run.entries, & &1["value"])

      # [[User(…)]]: the record sits at depth 2, cut, with a handle.
      %{"items" => [%{"items" => [%{"typeName" => "User", "handle" => handle} = user]}]} = deep
      refute Map.has_key?(user, "properties")

      assert {:ok,
              %{
                "total" => 2,
                "children" => [
                  %{"name" => "name", "value" => %{"value" => "Ann"}},
                  %{"name" => "age"}
                ]
              }} =
               Session.request(session, "value/expand", %{runId: "expand", handle: handle})

      assert %{"kind" => "array", "length" => 150, "handle" => list_handle} = long

      assert {:ok,
              %{
                "total" => 150,
                "children" => [%{"name" => "100", "value" => %{"value" => "100"}} | _]
              }} =
               Session.request(session, "value/expand", %{
                 runId: "expand",
                 handle: list_handle,
                 offset: 100,
                 limit: 5
               })
    end

    # import iskorka_fixture_pkg
    # iskorka_fixture_pkg.greeting()
    test "should run a module of an installed package from the plan's code paths" do
      ebin =
        package_ebin(:iskorka_fixture_pkg, """
        -module(iskorka_fixture_pkg).
        -export([greeting/0]).
        greeting() -> <<"hello from a package">>.
        """)

      module = ~S"""
      -module(main).
      -export([main/0]).

      main() ->
          (iskorka_probe:at(1))(iskorka_fixture_pkg:greeting()).
      """

      plan = plan([{1, 1}], shown: [{1, 1, "auto-log"}], code_paths: [ebin])
      run = Session.gleam_run(warm_session(), "package", module, plan)

      assert {:ok, %{"status" => "completed"}} = run.result
      assert [%{"line" => 1, "value" => %{"value" => "hello from a package"}}] = run.entries
    end

    test "should refuse a gleam/run without its module or plan" do
      session = Session.start()

      assert {:error, %{"code" => -32602, "message" => message}} =
               Session.request(session, "gleam/run", %{runId: "x", module: "-module(main)."})

      assert message =~ "params.plan"
    end
  end
end
