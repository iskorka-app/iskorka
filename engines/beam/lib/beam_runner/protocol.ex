defmodule BeamRunner.Protocol do
  @moduledoc """
  What the runner answers to each engine protocol method (0.4,
  `docs/protocol/engine-protocol-v0.1.md`). Capabilities are switched on
  together with the feature they describe: an engine must not promise what
  it cannot do yet.
  """

  alias BeamRunner.{JsonRpc, Runs}

  @protocol_version "0.4"
  @default_page 100
  @max_page 1000
  @expired_message "the values of this run are gone: a newer run replaced it, or it was stopped"
  @runner_version Mix.Project.config()[:version]

  def protocol_version, do: @protocol_version

  def engine do
    %{
      id: "elixir",
      version: "#{@runner_version} (Elixir #{System.version()}, OTP #{System.otp_release()})"
    }
  end

  # `#?` has no inline form in Elixir (no block comments): 0.4 lets the
  # engine leave `inline` out. `cancel: terminate`: Stop kills every process
  # of the run.
  def capabilities do
    %{
      languages: ["elixir"],
      environments: ["beam"],
      magicComments: %{line: "#?"},
      logpoints: true,
      loopGuard: false,
      lazyValues: true,
      cancel: "terminate"
    }
  end

  @doc """
  Answer to request `id`: `{:result, term}`, `{:error, code, message}`, or
  `:later` when someone else answers it (a run answers when it is over).
  """
  @spec handle_request(String.t(), term, JsonRpc.id()) ::
          {:result, term} | {:error, integer, String.t()} | :later
  def handle_request("initialize", %{"protocolVersion" => version}, _id)
      when is_binary(version) do
    {:result,
     %{protocolVersion: @protocol_version, engine: engine(), capabilities: capabilities()}}
  end

  def handle_request("initialize", _params, _id),
    do: {:error, JsonRpc.invalid_params(), "initialize needs params.protocolVersion (a string)"}

  # `loopGuard` is accepted and ignored: there are no loops to guard on the
  # BEAM, and a busy process does not hold the host up.
  def handle_request("run", %{"runId" => run_id, "code" => code} = params, id)
      when is_binary(run_id) and is_binary(code) do
    logpoints =
      for line <- List.wrap(params["logpoints"]), is_integer(line) and line > 0, do: line

    Runs.run(id, run_id, code, logpoints)
    :later
  end

  def handle_request("run", _params, _id),
    do: {:error, JsonRpc.invalid_params(), "run needs params.runId and params.code (strings)"}

  # Gleam on the BEAM: the app's own method, not the engine
  # protocol's. The host compiled the tab: `module` is the Erlang of module
  # `main`, `plan` says what its probes are (`BeamRunner.Gleam`). It answers,
  # stops and supersedes as `run` does.
  def handle_request("gleam/run", %{"runId" => run_id, "module" => module, "plan" => plan}, id)
      when is_binary(run_id) and is_binary(module) and is_map(plan) do
    Runs.run_gleam(id, run_id, module, plan)
    :later
  end

  def handle_request("gleam/run", _params, _id),
    do:
      {:error, JsonRpc.invalid_params(),
       "gleam/run needs params.runId and params.module (strings) and params.plan (an object)"}

  # A page is 100 children by default and at most 1000. BEAM has
  # no getters, so the answer is always `children`, never `value`.
  def handle_request("value/expand", %{"runId" => run_id, "handle" => handle} = params, _id)
      when is_binary(run_id) and is_integer(handle) do
    offset = Map.get(params, "offset", 0)
    limit = Map.get(params, "limit", @default_page)

    if is_integer(offset) and offset >= 0 and is_integer(limit) and limit > 0 do
      case Runs.expand(run_id, handle, offset, min(limit, @max_page)) do
        {:ok, expansion} -> {:result, expansion}
        :expired -> {:error, JsonRpc.value_expired(), @expired_message}
      end
    else
      {:error, JsonRpc.invalid_params(), "offset must be an integer ≥ 0 and limit an integer ≥ 1"}
    end
  end

  def handle_request("value/expand", _params, _id),
    do:
      {:error, JsonRpc.invalid_params(),
       "value/expand needs params.runId (a string) and params.handle (an integer)"}

  def handle_request(method, _params, _id),
    do: {:error, JsonRpc.method_not_found(), "unknown method #{method}"}

  @doc "Notifications have no answer; unknown ones are ignored, as the JS engine does."
  @spec handle_notification(String.t(), term) :: :ok
  def handle_notification("$/cancelRequest", %{"id" => id}) when is_integer(id) or is_binary(id),
    do: Runs.cancel(id)

  def handle_notification(_method, _params), do: :ok
end
