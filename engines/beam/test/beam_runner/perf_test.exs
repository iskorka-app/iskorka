defmodule BeamRunner.PerfTest do
  # The runner's numbers, against real runner VMs: cold start,
  # first and warm runs, Stop, a stream of a million lines, idle memory.
  #
  # Run with `mix test --only perf`. Each median is checked twice:
  # - against a loose absolute bound, which only a broken runner misses (CI
  #   runners are slow and shared);
  # - against the baseline of this platform in test/perf_baseline.json, if
  #   there is one, with the JS perf suite's rule: a regression is worse by
  #   both 25 % and an absolute margin (5 ms, 10 MiB), so noise on small
  #   numbers does not fail it.
  # `BEAM_PERF_BASELINE=write mix test --only perf` records this machine's
  # medians as its platform's baseline.
  use ExUnit.Case, async: false

  alias BeamRunner.Test.Session

  @moduletag :perf
  @moduletag timeout: 300_000

  @baseline_path Path.expand("../perf_baseline.json", __DIR__)

  # Absolute bounds: far above any healthy number, on any runner.
  @bounds %{
    cold_start_ms: 3_000,
    first_run_ms: 5_000,
    warm_run_20_lines_ms: 200,
    warm_run_300_lines_ms: 1_500,
    stop_ms: 500,
    run_after_stop_ms: 500,
    million_lines_ms: 60_000,
    million_lines_rss_growth_mib: 64,
    idle_rss_mib: 200
  }

  setup_all do
    on_exit(fn -> report() end)
    :ok
  end

  defp now_ms, do: System.monotonic_time(:microsecond) / 1000

  defp median(samples), do: samples |> Enum.sort() |> Enum.at(div(length(samples), 2))

  # Memory is reported and bounded, not held to the baseline: RSS on Unix
  # and the working set on Windows move with what the allocator kept, more
  # than any 25 %.
  @report_only [:idle_rss_mib]

  defp measure(name, samples) do
    value = Float.round(median(samples) * 1.0, 1)
    :persistent_term.put({__MODULE__, name}, value)
    IO.puts("[perf] #{name}: #{value}")
    assert value < @bounds[name], "#{name} = #{value}, bound #{@bounds[name]}"
    unless name in @report_only, do: check_baseline(name, value)
  end

  defp platform do
    {_family, os} = :os.type()
    arch = :erlang.system_info(:system_architecture) |> to_string() |> String.split("-") |> hd()
    "#{os}-#{arch}"
  end

  defp baseline do
    case File.read(@baseline_path) do
      {:ok, json} -> json |> JSON.decode!() |> Map.get(platform(), %{})
      {:error, _} -> %{}
    end
  end

  defp check_baseline(name, value) do
    margin = if String.ends_with?(Atom.to_string(name), "_mib"), do: 10, else: 5

    case baseline()[Atom.to_string(name)] do
      nil ->
        :ok

      base ->
        refute value > base * 1.25 and value - base > margin,
               "#{name} = #{value}, baseline #{base} on #{platform()}"
    end
  end

  defp report do
    values =
      for name <- Map.keys(@bounds),
          value = :persistent_term.get({__MODULE__, name}, nil),
          into: %{},
          do: {Atom.to_string(name), value}

    if System.get_env("BEAM_PERF_BASELINE") == "write" and map_size(values) == map_size(@bounds) do
      all =
        case File.read(@baseline_path) do
          {:ok, json} -> JSON.decode!(json)
          {:error, _} -> %{}
        end

      File.write!(@baseline_path, JSON.encode!(Map.put(all, platform(), values)) <> "\n")
      IO.puts("[perf] baseline written for #{platform()}")
    end
  end

  defp warm_session do
    session = Session.start()
    {:ok, _} = Session.run(session, "warm", ":ok").result
    session
  end

  # The 20- and 300-line benchmark snippets: half the lines bind, half are auto-logged.
  defp snippet(lines) do
    Enum.map_join(1..div(lines, 2), "\n", fn i ->
      "v#{i} = Enum.map(1..10, fn x -> x * #{i} end) |> Enum.sum()\nv#{i} + 1"
    end)
  end

  test "cold start: spawn to the answer to initialize" do
    samples =
      for _ <- 1..5 do
        session = Session.start()
        {:ok, _} = Session.request(session, "initialize", %{protocolVersion: "0.4"})
        ms = Session.age_ms(session)
        Session.close(session)
        ms
      end

    measure(:cold_start_ms, samples)
  end

  test "first run: spawn to the answer to the first run" do
    samples =
      for _ <- 1..3 do
        session = Session.start()
        {:ok, %{"status" => "completed"}} = Session.run(session, "first", snippet(20)).result
        ms = Session.age_ms(session)
        Session.close(session)
        ms
      end

    measure(:first_run_ms, samples)
  end

  test "warm runs of 20 and 300 lines, request to answer" do
    session = warm_session()

    for {lines, name} <- [{20, :warm_run_20_lines_ms}, {300, :warm_run_300_lines_ms}] do
      code = snippet(lines)

      samples =
        for i <- 1..7 do
          run_id = "warm-#{lines}-#{i}"
          started = now_ms()

          {:ok, %{"status" => "completed"}} =
            Session.request(session, "run", %{runId: run_id, code: code})

          ms = now_ms() - started
          # The type check comes after the answer: done before the next sample.
          Session.await_notification(session, run_id, "run/diagnostics")
          ms
        end

      measure(name, samples)
    end
  end

  # A fresh runner after one small run: what a tab that is not doing much holds.
  test "idle memory of a runner" do
    session = warm_session()
    {:ok, _} = Session.run(session, "small", "Enum.sum([1, 2, 3])").result
    measure(:idle_rss_mib, [Session.rss_mib(session)])
  end

  test "Stop of a busy run with a thousand processes, and the run after it" do
    session = warm_session()

    code = """
    for _ <- 1..1000, do: spawn(fn -> receive do: (:never -> :ok) end)
    for _ <- 1..4, do: spawn(fn -> Stream.repeatedly(fn -> :rand.uniform() end) |> Stream.run() end)
    Stream.repeatedly(fn -> :rand.uniform() end) |> Stream.run()
    """

    {stops, nexts} =
      for i <- 1..3 do
        id = Session.start_request(session, "run", %{runId: "busy-#{i}", code: code})
        Process.sleep(200)
        cancelled = now_ms()
        Session.notify(session, "$/cancelRequest", %{id: id})
        {:ok, %{"status" => "stopped"}} = Session.await(session, id)
        stopped = now_ms()
        {:ok, %{"status" => "completed"}} = Session.run(session, "after-#{i}", "1 + 1").result
        {stopped - cancelled, now_ms() - stopped}
      end
      |> Enum.unzip()

    measure(:stop_ms, stops)
    measure(:run_after_stop_ms, nexts)
  end

  test "a stream of a million lines" do
    session = warm_session()
    rss_before = Session.rss_mib(session)
    started = now_ms()
    run = Session.run(session, "million", "Enum.each(1..1_000_000, &IO.puts/1)", %{}, 120_000)
    ms = now_ms() - started
    assert {:ok, %{"status" => "completed"}} = run.result
    measure(:million_lines_ms, [ms])
    measure(:million_lines_rss_growth_mib, [max(Session.rss_mib(session) - rss_before, 0.0)])
  end
end
