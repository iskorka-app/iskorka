defmodule BeamRunner.LifecycleContractTest do
  # When a run is over, Stop, superseding and reset, against
  # real runner VMs with the runner's own flags (+S 2:2).
  use ExUnit.Case, async: true

  alias BeamRunner.Test.Session

  defp warm_session(opts \\ []) do
    session = Session.start(opts)
    {:ok, _} = Session.run(session, "warm", ":ok").result
    session
  end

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

  defp texts(entries),
    do: for(%{"source" => "console", "args" => [%{"value" => text}]} <- entries, do: text)

  describe "when a run is over" do
    test "should answer when the top level is done and send later output after the answer" do
      session = warm_session()

      run =
        Session.run(session, "late", "spawn(fn -> Process.sleep(50); IO.puts(\"late\") end)\n:ok")

      assert {:ok, %{"status" => "completed", "durationMs" => duration}} = run.result
      assert duration < 50

      assert %{"method" => "run/entries", "params" => %{"runId" => "late"} = params} =
               Session.next_message(session)

      assert texts(params["entries"]) == ["late"]
    end

    test "should not wait for an Agent the run started" do
      session = warm_session()

      run =
        Session.run(
          session,
          "agent",
          "{:ok, agent} = Agent.start_link(fn -> 41 end)\nAgent.get(agent, & &1 + 1)"
        )

      assert {:ok, %{"status" => "completed"}} = run.result
      assert [%{"line" => 2, "value" => %{"value" => "42"}}] = run.entries
    end
  end

  describe "Stop" do
    test "should stop an endless loop with a thousand processes quickly and run the next code right after" do
      session = warm_session()
      baseline = process_count(session)

      code = """
      for _ <- 1..1000, do: spawn(fn -> receive do: (:never -> :ok) end)
      for _ <- 1..4, do: spawn(fn -> Stream.repeatedly(fn -> :rand.uniform() end) |> Stream.run() end)
      Stream.repeatedly(fn -> :rand.uniform() end) |> Stream.run()
      """

      id = Session.start_request(session, "run", %{runId: "endless", code: code})
      Process.sleep(200)
      cancelled_at = System.monotonic_time(:microsecond)
      Session.notify(session, "$/cancelRequest", %{id: id})
      assert {:ok, %{"status" => "stopped"}} = Session.await(session, id)
      stop_ms = (System.monotonic_time(:microsecond) - cancelled_at) / 1000
      next = Session.run(session, "after-stop", "1 + 1")
      next_ms = (System.monotonic_time(:microsecond) - cancelled_at) / 1000 - stop_ms

      IO.puts(
        "[stop] cancel → stopped #{Float.round(stop_ms, 1)} ms (1005 processes, 5 busy, 2 schedulers); next run #{Float.round(next_ms, 1)} ms"
      )

      assert [%{"value" => %{"value" => "2"}}] = next.entries
      # Strict 50 ms is the local target; this bound catches regressions on CI.
      assert stop_ms < 500
      assert process_count(session) <= baseline + 1
    end

    test "should ignore a cancel for a run that has answered" do
      session = warm_session()
      id = Session.start_request(session, "run", %{runId: "answered", code: "1"})
      assert {:ok, %{"status" => "completed"}} = Session.await(session, id)
      Session.notify(session, "$/cancelRequest", %{id: id})
      assert {:ok, %{"status" => "completed"}} = Session.run(session, "after-cancel", "2").result
    end
  end

  describe "superseding and reset" do
    test "should kill the processes of an answered run when the next one starts" do
      session = warm_session()
      baseline = process_count(session)

      code = """
      spawn(fn -> Stream.repeatedly(fn -> Process.sleep(10); IO.puts("tick") end) |> Stream.run() end)
      spawn(fn -> Process.group_leader(self(), Process.whereis(:user)); Process.sleep(:infinity) end)
      :ok
      """

      assert {:ok, %{"status" => "completed"}} = Session.run(session, "ticking", code).result
      Process.sleep(100)
      assert {:ok, %{"status" => "completed"}} = Session.run(session, "next", ":next").result
      ticks = length(texts(Session.take_run(session, "ticking").entries))
      Process.sleep(100)

      assert length(texts(Session.take_run(session, "ticking").entries)) == 0,
             "ticks after #{ticks} kept coming"

      assert process_count(session) <= baseline + 1
    end

    test "should not let a process of a superseded run write into the next run" do
      session = warm_session()

      id =
        Session.start_request(session, "run", %{
          runId: "old",
          code: "spawn(fn -> Process.sleep(150); IO.puts(\"orphan\") end)\nProcess.sleep(5_000)"
        })

      Process.sleep(50)
      run = Session.run(session, "new", "Process.sleep(300)\n:done")
      assert {:ok, %{"status" => "superseded"}} = Session.await(session, id)
      refute "orphan" in texts(run.entries)
      refute "orphan" in texts(Session.take_run(session, "old").entries)
    end

    test "should stop applications the run started" do
      session = warm_session()

      assert {:ok, _} =
               Session.run(session, "start-app", "Application.ensure_all_started(:inets)").result

      run =
        Session.run(
          session,
          "check-app",
          "Enum.any?(Application.started_applications(), fn {app, _, _} -> app == :inets end)"
        )

      assert [%{"value" => %{"kind" => "boolean", "value" => false}}] = run.entries
    end
  end

  describe "limits" do
    test "should stop a process that outgrows the heap limit and keep the runner" do
      session = warm_session(env: [BEAM_RUNNER_MAX_HEAP_MIB: 64])
      run = Session.run(session, "heap", "Enum.to_list(1..20_000_000)")
      assert {:ok, %{"status" => "failed"}} = run.result
      assert [%{"name" => "exit", "message" => message}] = run.errors
      assert message =~ "heap limit of 64 MiB"
      assert {:ok, %{"status" => "completed"}} = Session.run(session, "after-heap", "1").result
    end

    test "should explain the process limit when spawn hits it" do
      session = warm_session(vm_flags: ["+P", "1024"])

      run =
        Session.run(
          session,
          "spawns",
          "for _ <- 1..2000, do: spawn(fn -> Process.sleep(:infinity) end)"
        )

      assert [%{"name" => "SystemLimitError", "message" => message}] = run.errors
      assert message =~ "at most 1024 processes"
      assert {:ok, %{"status" => "completed"}} = Session.run(session, "after-limit", "1").result
    end

    test "should answer, then exit with status 3 when the atom table is nearly full" do
      session = warm_session(vm_flags: ["+t", "32768"])
      # Enough new atoms to cross 90 % of the table, whatever the warm-up
      # left in it: that differs between OTP releases.
      code = """
      missing = trunc(:erlang.system_info(:atom_limit) * 0.9) - :erlang.system_info(:atom_count) + 100
      for i <- 1..missing, do: String.to_atom("atom_\#{i}")
      :done
      """

      assert {:ok, %{"status" => "completed"}} = Session.run(session, "atoms", code).result
      assert Session.exit_status(session) == 3
    end
  end
end
