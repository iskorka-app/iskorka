defmodule BeamRunner.Run.Collector do
  @moduledoc """
  One per run: the group leader of the run's processes, and the only sender
  of the run's messages, so they keep their order: entries, then
  `run/error`, `run/diagnostics`, the `run` response. Processes a run started
  outlive its answer, so entries of a `completed` or `failed` run
  keep coming after it; once a run is `stopped` or `superseded` the
  collector drops what is left in its mailbox.

  - **Entries** come from probes as messages and go out in `run/entries`
    batches about every 16 ms.
  - **IO requests** (`IO.puts`, `:io.format`, …) become `console` entries
    with the text as their argument. The line and level come from the
    writer's output tag (`BeamRunner.Probe`); output a library makes on its
    own has none: no line, level `log`.
  - **Limits**, as in the JS engine: at most 1000 entries per probe (a line and its source) and
    10 000 per run. Past them entries are only counted, and `dropped` carries
    running totals per line in the batch where they changed.

  The current collector is kept in an ETS table so that `BeamRunner.LogHandler`
  and `BeamRunner.UserProxy` can find the run of a process.
  """

  use GenServer

  alias BeamRunner.{Connection, Probe, Value}

  @batch_ms 16
  @max_per_probe 1000
  @max_per_run 10_000
  @table :beam_runner_runs

  @doc "Creates the table of the current collector; its owner must outlive the runs."
  def create_table, do: :ets.new(@table, [:named_table, :public, read_concurrency: true])

  @doc "Makes `collector` the one IO and logs of runs go to."
  def make_current(collector), do: :ets.insert(@table, {:current, collector})

  @doc "The collector of the current run, if any."
  def current do
    case :ets.whereis(@table) != :undefined and :ets.lookup(@table, :current) do
      [{:current, collector}] -> collector
      _ -> nil
    end
  end

  @doc """
  The table that keeps the values of `collector`'s run for `value/expand`,
  if it is a collector. The collector owns it, so the values go when the run
  is ended.
  """
  def values_table(collector) do
    case :ets.whereis(@table) != :undefined and :ets.lookup(@table, {:values, collector}) do
      [{_, table}] -> table
      _ -> nil
    end
  end

  @doc "Forgets an ended collector."
  def unregister(collector), do: :ets.delete(@table, {:values, collector})

  def start(run_id, request_id), do: GenServer.start(__MODULE__, {run_id, request_id})

  @doc "Waits until every entry the caller sent before is in the collector's batch."
  def sync(collector), do: GenServer.call(collector, :sync)

  @doc "Sends what is left, then the error and the `run` response."
  def finish(collector, outcome), do: GenServer.call(collector, {:finish, outcome})

  @doc """
  Sends the run's `run/diagnostics`, also an empty list: a client knows the
  check is done. A stopped or superseded run sends none.
  """
  def diagnostics(collector, diagnostics),
    do: GenServer.call(collector, {:diagnostics, diagnostics})

  @impl true
  def init({run_id, request_id}) do
    values = :ets.new(:beam_runner_values, [:set, :public])
    :ets.insert(@table, {{:values, self()}, values})

    {:ok,
     %{
       run_id: run_id,
       request_id: request_id,
       batch: [],
       timer: nil,
       answered: false,
       closed: false,
       total: 0,
       per_probe: %{},
       dropped: %{},
       dropped_changed: MapSet.new()
     }}
  end

  @impl true
  def handle_call(:sync, _from, state), do: {:reply, :ok, state}

  def handle_call({:finish, _outcome}, _from, %{answered: true} = state), do: {:reply, :ok, state}

  def handle_call({:finish, outcome}, _from, state) do
    state = flush(state)

    if outcome[:error],
      do: Connection.notify("run/error", %{runId: state.run_id, error: outcome.error})

    Connection.reply(state.request_id, %{status: outcome.status, durationMs: outcome.duration_ms})
    closed = outcome.status in ["stopped", "superseded"]
    {:reply, :ok, %{state | answered: true, closed: closed}}
  end

  def handle_call({:diagnostics, _diagnostics}, _from, %{closed: true} = state),
    do: {:reply, :ok, state}

  # Entries made before the check finished go out first.
  def handle_call({:diagnostics, diagnostics}, _from, state) do
    state = flush(state)
    Connection.notify("run/diagnostics", %{runId: state.run_id, diagnostics: diagnostics})
    {:reply, :ok, state}
  end

  @impl true
  def handle_info({:beam_runner_entry, entry}, state), do: {:noreply, add(entry, state)}

  def handle_info(:flush, state), do: {:noreply, flush(%{state | timer: nil})}

  def handle_info({:io_request, from, reply_as, request}, state) do
    {reply, texts} = io(request)
    # The tag first: once replied to, the writer runs on and may leave the
    # output call (and drop its tag) before the collector looks.
    {line, level} = output_tag(from)
    send(from, {:io_reply, reply_as, reply})

    state =
      Enum.reduce(texts, state, fn text, state ->
        add(%{line: line, source: "console", level: level, args: [Value.preview(text)]}, state)
      end)

    {:noreply, state}
  end

  # The IO protocol: the reply and the texts written. Reading is not supported.
  defp io({:put_chars, encoding, chars}),
    do: written(:unicode.characters_to_binary(chars, encoding))

  defp io({:put_chars, encoding, module, function, args}),
    do: io({:put_chars, encoding, apply(module, function, args)})

  defp io({:put_chars, chars}), do: io({:put_chars, :latin1, chars})

  defp io({:requests, requests}) do
    Enum.reduce_while(requests, {:ok, []}, fn request, {:ok, texts} ->
      case io(request) do
        {:ok, more} -> {:cont, {:ok, texts ++ more}}
        error -> {:halt, error}
      end
    end)
  end

  defp io({:setopts, _}), do: {:ok, []}
  defp io(:getopts), do: {[binary: true, encoding: :unicode], []}
  defp io({:getopts}), do: {[binary: true, encoding: :unicode], []}
  defp io(_request), do: {{:error, :enotsup}, []}

  defp written(text) when is_binary(text) and text != "",
    do: {:ok, [String.replace_suffix(text, "\n", "")]}

  defp written(text) when is_binary(text), do: {:ok, []}
  defp written(_invalid), do: {{:error, :put_chars}, []}

  defp output_tag(pid) do
    case Process.info(pid, {:dictionary, Probe.output_key()}) do
      {{:dictionary, _}, {line, level}} -> {line, level || "log"}
      _ -> {nil, "log"}
    end
  end

  defp add(_entry, %{closed: true} = state), do: state

  defp add(entry, state) do
    line = entry.line
    # The limit is per probe, as in the JS engine: console output and the
    # auto-log of one line count apart. Dropped entries are counted per line.
    probe = {line, entry.source}

    if state.total >= @max_per_run or Map.get(state.per_probe, probe, 0) >= @max_per_probe do
      %{
        schedule(state)
        | dropped: Map.update(state.dropped, line, 1, &(&1 + 1)),
          dropped_changed: MapSet.put(state.dropped_changed, line)
      }
    else
      %{
        schedule(state)
        | batch: [entry | state.batch],
          total: state.total + 1,
          per_probe: Map.update(state.per_probe, probe, 1, &(&1 + 1))
      }
    end
  end

  defp schedule(%{timer: nil} = state),
    do: %{state | timer: Process.send_after(self(), :flush, @batch_ms)}

  defp schedule(state), do: state

  defp flush(state) do
    if state.timer, do: Process.cancel_timer(state.timer)
    state = %{state | timer: nil}

    if state.batch == [] and MapSet.size(state.dropped_changed) == 0 do
      state
    else
      params = %{runId: state.run_id, entries: Enum.reverse(state.batch)}

      params =
        if MapSet.size(state.dropped_changed) == 0,
          do: params,
          else:
            Map.put(
              params,
              :dropped,
              for(line <- state.dropped_changed, do: %{line: line, count: state.dropped[line]})
            )

      Connection.notify("run/entries", params)
      %{state | batch: [], dropped_changed: MapSet.new()}
    end
  end
end
