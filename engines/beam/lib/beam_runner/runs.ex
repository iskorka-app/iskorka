defmodule BeamRunner.Runs do
  @moduledoc """
  The runs of this runner, one at a time.

  - **Warm-up.** The first compile in a fresh VM costs 80–107 ms:
    the runner compiles a small snippet at start, and a `run` that comes
    before that is done waits for it.
  - **A run** is a main process whose group leader is the run's
    `BeamRunner.Run.Collector`. It compiles the whole instrumented snippet
    with `Code.compile_quoted/2` (Elixir compiles the top level into a
    temporary module and calls it in this process), then compiles it once
    more as a function body without running it: only that check reports
    types and undefined calls on the top level. The check takes as long as
    the run itself (53 of 106 ms at 300 lines), so it comes after the
    answer: the run sends its warnings in one `run/diagnostics` once the
    check is done, empty when there are none.
  - **When a run is over**: it answers when its top level is
    done, as Browser runs do in protocol 0.3 and as Livebook cells do.
    Processes it started live on until the next `run` and still send
    entries: an `Agent` or a `GenServer` is normal on the BEAM and must not
    keep the run "running" forever. `BeamRunner.Run.Tracker` knows every
    process of the run.
  - **Stop.** `$/cancelRequest` for a run that has not answered kills all of
    its processes and answers `stopped`. After the answer it is ignored, as
    the JS engine does: the client shows Stop only while a run is running.
  - **Superseding.** The next `run` kills every process of the run before,
    answered or not; one that had not answered answers `superseded`.
  - **Reset** before each run: the previous run's processes are gone, the
    applications it started are stopped, its modules are purged (every module
    in memory that was not there after the warm-up). What `Mix.install`
    started and loaded stays (`install_done/2`): its applications and the
    modules of the packages' `mix.exs` are part of the VM from then on, as
    the packages' modules, loaded from files, are.
  - **Installing.** A run that installs packages (`BeamRunner.Install`) is
    not superseded: a `run` that comes meanwhile waits until the install is
    done, and only the latest one waits (an earlier one answers
    `superseded`). Stop kills the install. A run that ends while installing
    leaves Mix half way (its project stack, the working directory), so the
    runner answers and exits with status 3: the next run, or the one that
    was waiting, gets a fresh VM, where `Mix.install` finishes the install. Atoms are never
    collected: when the table is 90 % full after a run, the runner answers,
    sends the run's diagnostics and then exits with status 3, and the host
    starts a fresh one.
  """

  use GenServer

  alias BeamRunner.{Connection, Gleam, Install, Instrument, Probe}
  alias BeamRunner.Run.{Collector, Outcome, Tracker, Values}

  @check_module BeamRunner.Check
  @restart_exit_status 3
  @atom_table_full 0.9

  def start, do: GenServer.start(__MODULE__, [], name: __MODULE__)

  @doc """
  Starts a run of `code` with logpoints on the `logpoints` lines; the
  collector answers request `request_id` when it is over.
  """
  def run(request_id, run_id, code, logpoints \\ []),
    do: GenServer.cast(__MODULE__, {:run, request_id, run_id, {code, logpoints}})

  @doc "Starts a run of a Gleam tab compiled to Erlang (`BeamRunner.Gleam`); it goes as a run of `run/4` does."
  def run_gleam(request_id, run_id, module, plan),
    do: GenServer.cast(__MODULE__, {:run, request_id, run_id, {:gleam, module, plan}})

  @doc "Stops the run started by request `request_id`, if it has not answered yet."
  def cancel(request_id), do: GenServer.cast(__MODULE__, {:cancel, request_id})

  @doc "A page of the children behind `handle` of run `run_id`: `{:ok, expansion}` or `:expired`."
  def expand(run_id, handle, offset, limit),
    do: GenServer.call(__MODULE__, {:expand, run_id, handle, offset, limit})

  @doc "The current run has started to install packages (`BeamRunner.Install`)."
  def install_started, do: GenServer.call(__MODULE__, :install_started)

  @doc """
  The install is done: `apps` it started and `modules` it compiled in memory
  stay through the reset before each run from now on.
  """
  def install_done(apps, modules), do: GenServer.call(__MODULE__, {:install_done, apps, modules})

  @doc "Exit status of a runner that asks the host for a fresh VM."
  def restart_exit_status, do: @restart_exit_status

  @impl true
  def init([]) do
    Collector.create_table()
    runs = self()
    spawn_link(fn -> warm_up(runs) end)
    {:ok, %{warm: false, queued: nil, current: nil, baseline: MapSet.new(), kept_apps: []}}
  end

  @impl true
  def handle_cast({:run, request_id, run_id, source}, state)
      when not state.warm or (state.current != nil and state.current.installing) do
    if state.queued, do: answer_superseded(state.queued.request_id)
    {:noreply, %{state | queued: %{request_id: request_id, run_id: run_id, source: source}}}
  end

  def handle_cast({:run, request_id, run_id, source}, state) do
    {:noreply, start_run(end_current(state, "superseded"), request_id, run_id, source)}
  end

  def handle_cast({:cancel, request_id}, %{queued: %{request_id: request_id}} = state) do
    Connection.reply(request_id, %{status: "stopped", durationMs: 0})
    {:noreply, %{state | queued: nil}}
  end

  def handle_cast(
        {:cancel, request_id},
        %{current: %{request_id: request_id, answered: false}} = state
      ) do
    Tracker.kill_all(state.current.tracker)
    state = put_in(state.current.stopped, true)
    state = answer(state, %{status: "stopped", duration_ms: elapsed_ms(state.current.started)})
    if state.current.installing, do: restart_after_install(state)
    {:noreply, state}
  end

  def handle_cast({:cancel, _request_id}, state), do: {:noreply, state}

  # Values live while the run is current: a completed or failed run keeps
  # them (its processes may still make entries), a stopped or superseded one
  # does not.
  @impl true
  def handle_call(
        {:expand, run_id, handle, offset, limit},
        _from,
        %{current: %{run_id: run_id, stopped: false}} = state
      ) do
    table = Collector.values_table(state.current.collector)
    {:reply, if(table, do: Values.expand(table, handle, offset, limit), else: :expired), state}
  rescue
    # A handle whose path no longer leads anywhere is as good as gone.
    _ -> {:reply, :expired, state}
  end

  def handle_call({:expand, _run_id, _handle, _offset, _limit}, _from, state),
    do: {:reply, :expired, state}

  def handle_call(:install_started, _from, %{current: %{}} = state),
    do: {:reply, :ok, put_in(state.current.installing, true)}

  def handle_call({:install_done, apps, modules}, _from, state) do
    if state.queued, do: send(self(), :start_queued)

    state = %{
      state
      | kept_apps: Enum.uniq(state.kept_apps ++ apps),
        baseline: MapSet.union(state.baseline, MapSet.new(modules))
    }

    {:reply, :ok, if(state.current, do: put_in(state.current.installing, false), else: state)}
  end

  @impl true
  def handle_info(:warm, state) do
    state = %{state | warm: true, baseline: in_memory_modules()}

    case state.queued do
      nil -> {:noreply, state}
      run -> {:noreply, start_run(%{state | queued: nil}, run.request_id, run.run_id, run.source)}
    end
  end

  def handle_info(:start_queued, %{queued: run, current: current} = state)
      when run != nil and (current == nil or not current.installing) do
    state = end_current(%{state | queued: nil}, "superseded")
    {:noreply, start_run(state, run.request_id, run.run_id, run.source)}
  end

  def handle_info(:start_queued, state), do: {:noreply, state}

  def handle_info({:run_done, main, outcome}, %{current: %{main: main, answered: false}} = state),
    do: {:noreply, answer(state, outcome)}

  def handle_info({:run_done, _main, _outcome}, state), do: {:noreply, state}

  # The atom table is looked at once the type check, which makes atoms too, is done.
  def handle_info({:run_checked, main}, %{current: %{main: main}} = state) do
    if atom_table_full?(), do: Connection.halt(@restart_exit_status)
    {:noreply, state}
  end

  def handle_info({:run_checked, _main}, state), do: {:noreply, state}

  # The main process died without reporting: a linked process took it down,
  # or the VM killed it for outgrowing the heap limit.
  def handle_info(
        {:DOWN, ref, :process, _, reason},
        %{current: %{ref: ref, answered: false} = current} = state
      ) do
    error = %{kind: "runtime", name: "exit", message: down_message(reason)}

    state =
      answer(state, %{status: "failed", error: error, duration_ms: elapsed_ms(current.started)})

    # No check ran: the run still says its diagnostics are done.
    Collector.diagnostics(current.collector, [])
    if current.installing, do: restart_after_install(state)
    {:noreply, state}
  end

  def handle_info({:DOWN, _ref, :process, _, _reason}, state), do: {:noreply, state}
  def handle_info({:run_processes_gone, _tracker}, state), do: {:noreply, state}

  defp down_message(:killed),
    do:
      "the run's main process was killed: it may have outgrown the heap limit of #{BeamRunner.Limits.max_heap_mib()} MiB per process"

  defp down_message(reason), do: Exception.format_exit(reason)

  defp answer(state, outcome) do
    Collector.finish(state.current.collector, outcome)
    put_in(state.current.answered, true)
  end

  defp start_run(state, request_id, run_id, source) do
    purge_run_modules(state.baseline)
    {:ok, collector} = Collector.start(run_id, request_id)
    Collector.make_current(collector)
    runs = self()
    started = System.monotonic_time(:microsecond)

    main =
      spawn(fn ->
        receive do
          :go -> main(source, collector, runs)
        end
      end)

    ref = Process.monitor(main)
    tracker = Tracker.start(main, runs)
    apps_before = started_applications()
    send(main, :go)

    current = %{
      request_id: request_id,
      run_id: run_id,
      stopped: false,
      collector: collector,
      main: main,
      ref: ref,
      tracker: tracker,
      apps_before: apps_before,
      started: started,
      answered: false,
      installing: false
    }

    %{state | current: current}
  end

  # Ends the current run for good: its processes are killed, the
  # applications it started are stopped; a run that has not answered answers
  # `status`.
  defp end_current(%{current: nil} = state, _status), do: state

  defp end_current(%{current: current} = state, status) do
    Process.demonitor(current.ref, [:flush])
    Tracker.kill_all(current.tracker)
    Tracker.stop(current.tracker)

    state =
      if current.answered,
        do: state,
        else: answer(state, %{status: status, duration_ms: elapsed_ms(current.started)})

    stop_applications(started_applications() -- (current.apps_before ++ state.kept_apps))
    Collector.unregister(current.collector)
    Process.exit(current.collector, :kill)
    %{state | current: nil}
  end

  # The run's answer goes first; the host starts a fresh VM and sends it a run
  # that was waiting, if any.
  defp restart_after_install(_state) do
    Install.clean_up_killed()
    Connection.halt(@restart_exit_status)
  end

  defp started_applications, do: for({app, _, _} <- Application.started_applications(), do: app)

  defp stop_applications(apps), do: Enum.each(apps, &Application.stop/1)

  defp atom_table_full?,
    do: :erlang.system_info(:atom_count) >= @atom_table_full * :erlang.system_info(:atom_limit)

  defp answer_superseded(request_id),
    do: Connection.reply(request_id, %{status: "superseded", durationMs: 0})

  defp main(source, collector, runs) do
    Process.group_leader(self(), collector)
    {outcome, diagnostics} = execute(source)
    Collector.sync(collector)
    send(runs, {:run_done, self(), outcome})
    Collector.diagnostics(collector, diagnostics.())
    send(runs, {:run_checked, self()})
  end

  defp execute({:gleam, module, plan}), do: Gleam.execute(module, plan)

  defp execute({code, logpoints}) do
    started = System.monotonic_time(:microsecond)

    case Instrument.instrument(code, logpoints) do
      {:error, syntax} ->
        outcome = %{
          status: "failed",
          error: Outcome.syntax_error(syntax),
          duration_ms: elapsed_ms(started)
        }

        {outcome, fn -> [] end}

      {:ok, instrumented, info} ->
        Install.before_run(instrumented)
        {result, diagnostics} = Code.with_diagnostics(fn -> compile_and_run(instrumented) end)
        duration_ms = elapsed_ms(started)
        error = Outcome.error(result, Probe.started?(), diagnostics, code)

        outcome = %{
          status: if(error, do: "failed", else: "completed"),
          error: error,
          duration_ms: duration_ms
        }

        # The run's warnings with the check's, once the run has answered.
        {outcome,
         fn ->
           checked = if error && error.kind == "syntax", do: [], else: check(instrumented)

           Enum.map(
             info.diagnostics,
             &Map.merge(&1, %{severity: "warning", source: "instrumentation"})
           ) ++
             Outcome.diagnostics(diagnostics ++ checked, info, code)
         end}
    end
  end

  defp compile_and_run(instrumented) do
    Code.compile_quoted(instrumented, Instrument.file_name())
    :ok
  rescue
    error -> {:error, error, __STACKTRACE__}
  catch
    kind, reason -> {kind, reason, __STACKTRACE__}
  end

  # The snippet as the body of a function that is never called: the compiler
  # type checks function bodies and their remote calls, not script top levels.
  # Only its warnings count; an error here is the wrapping's, not the code's
  # (the run itself compiled the code and reported its errors).
  defp check(instrumented) do
    # A check the next run killed halfway may have left its module behind.
    purge(@check_module)

    wrapped =
      quote(do: defmodule(unquote(@check_module), do: def(__check__, do: unquote(instrumented))))

    {_, diagnostics} =
      Code.with_diagnostics(fn ->
        try do
          Code.compile_quoted(wrapped, Instrument.file_name())
        rescue
          _wrapping_error -> :not_compiled
        end
      end)

    purge(@check_module)
    Enum.filter(diagnostics, &(&1.severity == :warning))
  end

  # Goes through the same path as a run, with a group leader that drops the
  # probe's entries and answers no IO (the warm-up snippet makes none).
  defp warm_up(runs) do
    sink = spawn_link(fn -> drop_messages() end)
    Process.group_leader(self(), sink)

    {:ok, instrumented, _info} =
      Instrument.instrument("x = [1, 2] |> Enum.map(fn v -> v * 2 end)\n{:ok, x}")

    Code.with_diagnostics(fn -> Code.compile_quoted(instrumented, "warm-up.exs") end)
    check(instrumented)
    Process.unlink(sink)
    Process.exit(sink, :kill)
    send(runs, :warm)
  end

  defp drop_messages do
    receive do
      _ -> drop_messages()
    end
  end

  defp in_memory_modules,
    do: for({module, []} <- :code.all_loaded(), into: MapSet.new(), do: module)

  defp purge_run_modules(baseline) do
    for module <- in_memory_modules(), not MapSet.member?(baseline, module), do: purge(module)
  end

  defp purge(module) do
    :code.purge(module)
    :code.delete(module)
    :code.purge(module)
  end

  defp elapsed_ms(started), do: round((System.monotonic_time(:microsecond) - started) / 1000)
end
