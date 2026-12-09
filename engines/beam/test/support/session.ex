defmodule BeamRunner.Test.Session do
  @moduledoc false
  # A protocol client of a runner started as its own OS process, the way the
  # desktop host will start it: requests on stdin, answers read from the
  # protocol fd — fd 3 on Unix, fd 1 on Windows (OsProcess.protocol_fd/0).
  # Port cannot hand a child fd 3, so in fd 3 mode the runner is started
  # through `sh -c 'exec … 3>&1 1>&2'`: the port reads the child's fd 3 and
  # the child's stdout goes to stderr. The VM is killed when the test exits,
  # whatever state it is in.

  use GenServer

  import ExUnit.Callbacks, only: [on_exit: 1]

  alias BeamRunner.{Frame, Launch}
  alias BeamRunner.Test.OsProcess

  @timeout 5_000

  def start(opts \\ []) do
    {:ok, session} = GenServer.start_link(__MODULE__, opts)
    os_pid = GenServer.call(session, :os_pid)
    on_exit(fn -> if OsProcess.alive?(os_pid), do: OsProcess.kill(os_pid) end)
    session
  end

  @doc "Waits until the runner VM exits on its own; its exit status."
  def exit_status(session, timeout \\ @timeout),
    do: GenServer.call(session, :exit_status, timeout)

  @doc "Milliseconds from spawning the VM to now."
  def age_ms(session), do: GenServer.call(session, :age_ms)

  @doc "`{:ok, result}` or `{:error, %{\"code\" => …, \"message\" => …}}`."
  def request(session, method, params \\ nil, timeout \\ @timeout),
    do: GenServer.call(session, {:request, method, params}, timeout + 1_000)

  @doc "Sends a request without waiting; `await/2` takes its answer."
  def start_request(session, method, params \\ nil),
    do: GenServer.call(session, {:start_request, method, params})

  def await(session, id, timeout \\ @timeout),
    do: GenServer.call(session, {:await, id}, timeout + 1_000)

  @doc """
  Runs `code` as run `run_id` and gathers what the run sent: the `run`
  answer, its entries (from every `run/entries` batch, in order), errors and
  diagnostics. Entries and errors come before the answer; a completed or
  failed run sends its diagnostics once after it (the type check runs then),
  which this waits for.
  """
  def run(session, run_id, code, params \\ %{}, timeout \\ @timeout) do
    result = request(session, "run", Map.merge(%{runId: run_id, code: code}, params), timeout)
    gather(session, run_id, result, timeout)
  end

  @doc "`run/5` for a Gleam module compiled to Erlang (`gleam/run`): `module` is its Erlang, `plan` its probes."
  def gleam_run(session, run_id, module, plan, timeout \\ @timeout) do
    result =
      request(session, "gleam/run", %{runId: run_id, module: module, plan: plan}, timeout)

    gather(session, run_id, result, timeout)
  end

  defp gather(session, run_id, result, timeout) do
    if match?({:ok, %{"status" => status}} when status in ["completed", "failed"], result),
      do: :ok = await_notification(session, run_id, "run/diagnostics", timeout)

    Map.put(take_run(session, run_id), :result, result)
  end

  @doc "Waits until a `method` notification of run `run_id` has been read."
  def await_notification(session, run_id, method, timeout \\ @timeout) do
    deadline = System.monotonic_time(:millisecond) + timeout

    poll_notification(session, run_id, method, deadline)
  end

  defp poll_notification(session, run_id, method, deadline) do
    cond do
      GenServer.call(session, {:has_notification, run_id, method}) ->
        :ok

      System.monotonic_time(:millisecond) > deadline ->
        :timeout

      true ->
        Process.sleep(2)
        poll_notification(session, run_id, method, deadline)
    end
  end

  @doc "Takes the notifications of run `run_id` read so far, grouped."
  def take_run(session, run_id) do
    messages = GenServer.call(session, {:take_run, run_id})
    of = fn method -> for %{"method" => ^method, "params" => params} <- messages, do: params end

    %{
      entries: Enum.flat_map(of.("run/entries"), & &1["entries"]),
      # The `dropped` of each batch that had one, in order.
      dropped: for(%{"dropped" => dropped} <- of.("run/entries"), do: dropped),
      errors: Enum.map(of.("run/error"), & &1["error"]),
      diagnostics: Enum.flat_map(of.("run/diagnostics"), & &1["diagnostics"])
    }
  end

  @doc "Resident memory of the runner VM, MiB."
  def rss_mib(session), do: OsProcess.rss_mib(GenServer.call(session, :os_pid))

  def notify(session, method, params),
    do: GenServer.call(session, {:raw, frame(%{jsonrpc: "2.0", method: method, params: params})})

  def send_raw(session, bytes), do: GenServer.call(session, {:raw, bytes})

  @doc "The next message that answers no request of this session (errors without an id, notifications)."
  def next_message(session, timeout \\ @timeout),
    do: GenServer.call(session, {:next_message, timeout}, timeout + 1_000)

  @doc "Messages read so far, in order, that answer no request (does not wait)."
  def unsolicited(session), do: GenServer.call(session, :unsolicited)

  @doc "Closes the runner's stdin and waits for its VM to exit; milliseconds."
  def close(session) do
    os_pid = GenServer.call(session, :os_pid)
    started = System.monotonic_time(:microsecond)
    GenServer.call(session, :close)
    wait_gone(os_pid, @timeout)
    (System.monotonic_time(:microsecond) - started) / 1000
  end

  # A frame as the host writes it. On Windows the runner reads stdin with
  # \r\n turned into \n, per read: a \r and \n split across two writes lost
  # bytes (CI run 45386390056). So there the host writes headers with \n
  # only, which the runner accepts and nothing can rewrite.
  def frame(message) do
    body = JSON.encode!(message)

    if OsProcess.windows?(),
      do: "Content-Length: #{byte_size(body)}\n\n" <> body,
      else: IO.iodata_to_binary(Frame.encode(body))
  end

  @impl true
  def init(opts) do
    protocol_fd = Keyword.get(opts, :protocol_fd, OsProcess.protocol_fd())

    {exe, args} =
      Launch.command(protocol_fd: protocol_fd, vm_flags: Keyword.get(opts, :vm_flags, []))

    cd = if opts[:cwd], do: [{:cd, opts[:cwd]}], else: []
    env = for {name, value} <- Keyword.get(opts, :env, []), do: {~c"#{name}", ~c"#{value}"}
    cd = [{:env, env} | cd]

    {exe, args} =
      if protocol_fd == 3,
        do: {System.find_executable("sh"), ["-c", ~s(exec "$0" "$@" 3>&1 1>&2), exe | args]},
        else: {exe, args}

    started = System.monotonic_time(:microsecond)
    port = Port.open({:spawn_executable, exe}, [:binary, :exit_status, {:args, args} | cd])
    {:os_pid, os_pid} = Port.info(port, :os_pid)

    {:ok,
     %{
       port: port,
       os_pid: os_pid,
       started: started,
       buffer: "",
       next_id: 1,
       pending: %{},
       responses: %{},
       unsolicited: :queue.new(),
       waiting: nil,
       exit_status: nil,
       exit_waiters: []
     }}
  end

  @impl true
  def handle_call(:os_pid, _from, state), do: {:reply, state.os_pid, state}

  def handle_call(:exit_status, from, %{exit_status: nil} = state),
    do: {:noreply, %{state | exit_waiters: [from | state.exit_waiters]}}

  def handle_call(:exit_status, _from, state), do: {:reply, state.exit_status, state}

  def handle_call(:age_ms, _from, state),
    do: {:reply, (System.monotonic_time(:microsecond) - state.started) / 1000, state}

  def handle_call({:request, method, params}, from, state) do
    id = state.next_id
    Port.command(state.port, frame(%{jsonrpc: "2.0", id: id, method: method, params: params}))
    {:noreply, %{state | next_id: id + 1, pending: Map.put(state.pending, id, from)}}
  end

  def handle_call({:start_request, method, params}, _from, state) do
    id = state.next_id
    Port.command(state.port, frame(%{jsonrpc: "2.0", id: id, method: method, params: params}))
    {:reply, id, %{state | next_id: id + 1, pending: Map.put(state.pending, id, :awaiting)}}
  end

  def handle_call({:await, id}, from, state) do
    case Map.pop(state.responses, id) do
      {nil, _} -> {:noreply, %{state | pending: Map.put(state.pending, id, from)}}
      {response, responses} -> {:reply, response, %{state | responses: responses}}
    end
  end

  def handle_call({:take_run, run_id}, _from, state) do
    {taken, kept} =
      state.unsolicited
      |> :queue.to_list()
      |> Enum.split_with(&match?(%{"params" => %{"runId" => ^run_id}}, &1))

    {:reply, taken, %{state | unsolicited: :queue.from_list(kept)}}
  end

  def handle_call({:has_notification, run_id, method}, _from, state) do
    found? =
      state.unsolicited
      |> :queue.to_list()
      |> Enum.any?(&match?(%{"method" => ^method, "params" => %{"runId" => ^run_id}}, &1))

    {:reply, found?, state}
  end

  def handle_call({:raw, bytes}, _from, state) do
    Port.command(state.port, bytes)
    {:reply, :ok, state}
  end

  def handle_call({:next_message, timeout}, from, state) do
    case :queue.out(state.unsolicited) do
      {{:value, message}, rest} ->
        {:reply, message, %{state | unsolicited: rest}}

      {:empty, _} ->
        timer = Process.send_after(self(), :next_message_timeout, timeout)
        {:noreply, %{state | waiting: {from, timer}}}
    end
  end

  def handle_call(:unsolicited, _from, state),
    do: {:reply, :queue.to_list(state.unsolicited), state}

  def handle_call(:close, _from, state) do
    Port.close(state.port)
    {:reply, :ok, state}
  end

  @impl true
  def handle_info({port, {:data, data}}, %{port: port} = state) do
    {frames, rest} = Frame.decode(state.buffer <> data)
    {:noreply, Enum.reduce(frames, %{state | buffer: rest}, &deliver/2)}
  end

  def handle_info({port, {:exit_status, status}}, %{port: port} = state) do
    for {_id, from} <- state.pending,
        from != :awaiting,
        do: GenServer.reply(from, {:error, {:runner_exited, status}})

    for from <- state.exit_waiters, do: GenServer.reply(from, status)
    {:noreply, %{state | pending: %{}, exit_status: status, exit_waiters: []}}
  end

  def handle_info(:next_message_timeout, %{waiting: {from, _}} = state) do
    GenServer.reply(from, :timeout)
    {:noreply, %{state | waiting: nil}}
  end

  def handle_info(:next_message_timeout, state), do: {:noreply, state}

  # Anything on the protocol fd that is not a frame is a broken channel; the
  # test sees it as a message.
  defp deliver({:bad_header, bytes}, state), do: unsolicited({:junk, bytes}, state)

  defp deliver({:ok, body}, state) do
    message = JSON.decode!(body)

    case Map.pop(state.pending, message["id"]) do
      {nil, _} ->
        unsolicited(message, state)

      {:awaiting, pending} ->
        %{
          state
          | pending: pending,
            responses: Map.put(state.responses, message["id"], response(message))
        }

      {from, pending} ->
        GenServer.reply(from, response(message))
        %{state | pending: pending}
    end
  end

  defp response(%{"error" => error}), do: {:error, error}
  defp response(message), do: {:ok, message["result"]}

  defp unsolicited(message, %{waiting: {from, timer}} = state) do
    Process.cancel_timer(timer)
    GenServer.reply(from, message)
    %{state | waiting: nil}
  end

  defp unsolicited(message, state),
    do: %{state | unsolicited: :queue.in(message, state.unsolicited)}

  defp wait_gone(os_pid, budget_ms) when budget_ms <= 0,
    do: raise("runner VM #{os_pid} still alive after its stdin closed")

  defp wait_gone(os_pid, budget_ms) do
    if OsProcess.alive?(os_pid) do
      Process.sleep(10)
      wait_gone(os_pid, budget_ms - 10)
    else
      :ok
    end
  end
end
