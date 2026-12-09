defmodule BeamRunner.ExpandContractTest do
  # value/expand, against a real runner VM: handles on what the
  # preview cut, pages of children, and when the values are gone.
  use ExUnit.Case, async: true

  alias BeamRunner.Test.Session

  setup_all do
    session = Session.start()
    {:ok, _} = Session.run(session, "warm", ":ok").result
    {:ok, session: session}
  end

  defp value(session, run_id, code) do
    [%{"value" => value} | _] = Session.run(session, run_id, code).entries
    value
  end

  defp expand(session, run_id, handle, page \\ %{}),
    do:
      Session.request(session, "value/expand", Map.merge(%{runId: run_id, handle: handle}, page))

  test "should page through a map of 10 000 keys with value/expand", %{session: session} do
    value = value(session, "big-map", "Map.new(1..10_000, &{\"k\#{&1}\", &1})")
    assert %{"kind" => "map", "size" => 10_000, "handle" => handle, "entries" => preview} = value
    assert length(preview) == 100

    assert {:ok, %{"kind" => "children", "total" => 10_000, "children" => page}} =
             expand(session, "big-map", handle, %{offset: 100, limit: 100})

    assert length(page) == 100
    assert %{"key" => %{"kind" => "string"}, "value" => %{"kind" => "number"}} = hd(page)

    # The first page is what the preview showed, in the same order.
    {:ok, %{"children" => first}} = expand(session, "big-map", handle, %{offset: 0, limit: 100})

    assert Enum.map(first, &{&1["key"], &1["value"]}) ==
             Enum.map(preview, &{&1["key"], &1["value"]})
  end

  test "should name list children by index and show each one level below", %{session: session} do
    value = value(session, "nested", "[[[1, [2]]]]")
    # Depth 0 → 1 → 2: the list at depth 2 is cut and has a handle.
    assert %{
             "items" => [
               %{"items" => [%{"kind" => "array", "length" => 2, "handle" => handle} = cut]}
             ]
           } = value

    refute Map.has_key?(cut, "items")

    assert {:ok, %{"total" => 2, "children" => [first, second]}} =
             expand(session, "nested", handle)

    assert first == %{"name" => "0", "value" => %{"kind" => "number", "value" => "1"}}
    # One level below the page's root: [2] shows its item.
    assert %{"name" => "1", "value" => %{"kind" => "array", "items" => [%{"value" => "2"}]}} =
             second
  end

  test "should give the rest of a long list in pages, 1000 at most", %{session: session} do
    value = value(session, "long-list", "Enum.to_list(1..1500)")
    assert %{"length" => 1500, "handle" => handle} = value

    assert {:ok, %{"total" => 1500, "children" => children}} =
             expand(session, "long-list", handle, %{offset: 100, limit: 5000})

    assert length(children) == 1000
    assert hd(children)["name"] == "100"
  end

  test "should name struct fields and leave set items unnamed", %{session: session} do
    value =
      value(
        session,
        "shapes",
        "{Enum.to_list(1..101), MapSet.new(1..101), %{s: Map.from_struct(URI.parse(\"https://x\"))}}"
      )

    assert %{"items" => [list, set, _]} = value

    assert {:ok, %{"children" => [%{"name" => "0"} | _]}} =
             expand(session, "shapes", list["handle"], %{limit: 1})

    assert {:ok, %{"children" => [set_item | _]}} =
             expand(session, "shapes", set["handle"], %{limit: 1})

    refute Map.has_key?(set_item, "name")
    refute Map.has_key?(set_item, "key")
  end

  test "should answer valueExpired for a run the next run replaced, and for an unknown handle", %{
    session: session
  } do
    %{"handle" => handle} = value(session, "old", "Enum.to_list(1..200)")
    assert {:ok, _} = expand(session, "old", handle)

    Session.run(session, "newer", ":ok")
    assert {:error, %{"code" => -32001}} = expand(session, "old", handle)
    assert {:error, %{"code" => -32001}} = expand(session, "newer", 123_456_789)
  end

  test "should answer valueExpired for a stopped run", %{session: session} do
    id =
      Session.start_request(session, "run", %{
        runId: "stopped",
        code: "Enum.to_list(1..200)\nProcess.sleep(5_000)"
      })

    assert %{
             "method" => "run/entries",
             "params" => %{"entries" => [%{"value" => %{"handle" => handle}}]}
           } =
             Session.next_message(session)

    Session.notify(session, "$/cancelRequest", %{id: id})
    assert {:ok, %{"status" => "stopped"}} = Session.await(session, id)
    assert {:error, %{"code" => -32001}} = expand(session, "stopped", handle)
  end

  test "should keep the values of a failed run", %{session: session} do
    run = Session.run(session, "failed", "Enum.to_list(1..200)\nraise \"after the value\"")
    assert {:ok, %{"status" => "failed"}} = run.result
    [%{"value" => %{"handle" => handle}}] = run.entries
    assert {:ok, %{"total" => 200}} = expand(session, "failed", handle)
  end

  test "should refuse a page with a negative offset", %{session: session} do
    %{"handle" => handle} = value(session, "params", "Enum.to_list(1..200)")
    assert {:error, %{"code" => -32602}} = expand(session, "params", handle, %{offset: -1})
  end
end
