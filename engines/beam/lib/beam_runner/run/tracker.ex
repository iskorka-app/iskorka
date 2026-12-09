defmodule BeamRunner.Run.Tracker do
  @moduledoc """
  Knows every process of a run. A trace session follows
  the run's main process with `set_on_spawn`, so every process it spawns,
  and every process those spawn, is reported here, even one that switched
  its group leader. A trace session (OTP 27+) does not take tracing away
  from tab code.

  Work handed to processes outside the run is not followed: an OTP
  application the run starts belongs to its application master, a child of
  a supervisor started elsewhere to that supervisor. `BeamRunner.Runs`
  stops applications a run started when the run is reset.
  """

  @session_name :beam_runner_run

  @doc """
  Starts tracking `main`, which must not run tab code yet: spawn it waiting
  for a message, call this, then let it go. `owner` gets `{:run_processes_gone,
  tracker}` when the last process of the run exits.
  """
  def start(main, owner) do
    tracker = spawn(fn -> init(main, owner) end)
    send(tracker, {:watch, self()})

    receive do
      {:watching, ^tracker} -> tracker
    end
  end

  @doc "The processes of the run that are alive now."
  def live(tracker) do
    ref = Process.monitor(tracker)
    send(tracker, {:live, self(), ref})

    receive do
      {:live, ^ref, pids} ->
        Process.demonitor(ref, [:flush])
        pids

      {:DOWN, ^ref, :process, _, _} ->
        []
    end
  end

  @doc "Kills every process of the run and waits until they are gone; ms."
  def kill_all(tracker) do
    started = System.monotonic_time(:microsecond)
    kill_until_gone(tracker)
    (System.monotonic_time(:microsecond) - started) / 1000
  end

  @doc "Stops tracking: ends the trace session and the tracker."
  def stop(tracker) do
    send(tracker, :stop)
    :ok
  end

  defp kill_until_gone(tracker) do
    case live(tracker) do
      [] ->
        :ok

      pids ->
        refs = for pid <- pids, do: Process.monitor(pid)
        Enum.each(pids, &Process.exit(&1, :kill))

        for ref <- refs do
          receive do
            {:DOWN, ^ref, :process, _, _} -> :ok
          end
        end

        kill_until_gone(tracker)
    end
  end

  defp init(main, owner) do
    receive do
      {:watch, from} ->
        session = :trace.session_create(@session_name, self(), [])
        :trace.process(session, main, true, [:procs, :set_on_spawn])
        send(from, {:watching, self()})
        loop(%{session: session, owner: owner, live: MapSet.new([main]), reported: false})
    end
  end

  defp loop(state) do
    receive do
      {:trace, _parent, :spawn, child, _mfa} ->
        loop(%{state | live: MapSet.put(state.live, child)})

      {:trace, pid, :exit, _reason} ->
        state |> Map.update!(:live, &MapSet.delete(&1, pid)) |> report_if_gone() |> loop()

      {:live, from, ref} ->
        send(from, {:live, ref, Enum.filter(state.live, &Process.alive?/1)})
        loop(state)

      :stop ->
        :trace.session_destroy(state.session)

      _other_trace_event ->
        loop(state)
    end
  end

  defp report_if_gone(%{reported: false} = state) do
    if MapSet.size(state.live) == 0 do
      send(state.owner, {:run_processes_gone, self()})
      %{state | reported: true}
    else
      state
    end
  end

  defp report_if_gone(state), do: state
end
