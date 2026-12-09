defmodule BeamRunner.Connection do
  @moduledoc """
  The runner's end of the protocol channel: reads frames from stdin, writes
  frames to the protocol fd (3 by default, see `BeamRunner.CLI`). Every
  outgoing frame goes through this process, so frames never interleave.
  Stops normally when stdin closes: the host is gone.

  One port for both directions: on Windows a second port on the same fds
  (`[:out]` only) still received the input and took it from the first one.
  """

  use GenServer

  alias BeamRunner.{Frame, JsonRpc, Protocol, Trace}

  def start(opts), do: GenServer.start(__MODULE__, opts, name: __MODULE__)

  @doc "Answers request `id` with `result`."
  def reply(id, result), do: GenServer.cast(__MODULE__, {:send, JsonRpc.result(id, result)})

  @doc "Sends a notification to the client."
  def notify(method, params),
    do: GenServer.cast(__MODULE__, {:send, JsonRpc.notification(method, params)})

  @doc "Halts the VM with `status` once everything sent before is written."
  def halt(status), do: GenServer.cast(__MODULE__, {:halt, status})

  @impl true
  def init(opts) do
    port =
      :erlang.open_port(
        {:fd, Keyword.fetch!(opts, :in_fd), Keyword.fetch!(opts, :out_fd)},
        [:binary, :eof]
      )

    Trace.stage("port_opened", %{port: inspect(port)})
    {:ok, %{port: port, buffer: ""}}
  end

  @impl true
  def handle_info({port, {:data, data}}, %{port: port} = state) do
    Trace.stage("data", %{bytes: byte_size(data)})
    {frames, rest} = Frame.decode(state.buffer <> data)
    Enum.each(frames, &handle_frame(&1, port))
    {:noreply, %{state | buffer: rest}}
  end

  def handle_info({port, :eof}, %{port: port} = state) do
    Trace.stage("eof")
    {:stop, :normal, state}
  end

  @impl true
  def handle_cast({:send, message}, state) do
    write(state.port, message)
    {:noreply, state}
  end

  # halt/1 with an integer flushes port output first.
  def handle_cast({:halt, status}, state) do
    Trace.stage("halt", %{status: status})
    System.halt(status)
    {:noreply, state}
  end

  defp handle_frame({:bad_header, skipped}, port) do
    write(
      port,
      JsonRpc.error(
        nil,
        JsonRpc.parse_error(),
        "bad frame header, skipped #{byte_size(skipped)} bytes"
      )
    )
  end

  defp handle_frame({:ok, body}, port) do
    case JsonRpc.decode(body) do
      {:request, id, method, params} -> answer(port, id, method, params)
      {:notification, method, params} -> Protocol.handle_notification(method, params)
      {:response, _id, _message} -> :ok
      {:invalid, id, code, message} -> write(port, JsonRpc.error(id, code, message))
    end
  end

  defp answer(port, id, method, params) do
    case Protocol.handle_request(method, params, id) do
      {:result, result} -> write(port, JsonRpc.result(id, result))
      {:error, code, message} -> write(port, JsonRpc.error(id, code, message))
      :later -> :ok
    end
  rescue
    error -> write(port, JsonRpc.error(id, JsonRpc.internal_error(), Exception.message(error)))
  end

  defp write(port, message) do
    frame = Frame.encode(JsonRpc.encode(message))
    Trace.stage("writing", %{bytes: IO.iodata_length(frame)})
    Port.command(port, frame)
    Trace.stage("written", %{bytes: IO.iodata_length(frame)})
  end
end
