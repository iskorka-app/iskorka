defmodule BeamRunner.JsonRpc do
  @moduledoc """
  JSON-RPC 2.0 messages of the engine protocol: decoding what the client
  sends and building what the runner sends back. Error codes are the ones of
  `packages/engine-protocol/src/json-rpc.ts` plus the standard ones.
  """

  @parse_error -32700
  @invalid_request -32600
  @method_not_found -32601
  @invalid_params -32602
  @internal_error -32603
  @value_expired -32001

  def parse_error, do: @parse_error
  def invalid_request, do: @invalid_request
  def method_not_found, do: @method_not_found
  def invalid_params, do: @invalid_params
  def internal_error, do: @internal_error
  def value_expired, do: @value_expired

  @type id :: integer | String.t() | nil
  @type message ::
          {:request, id, String.t(), term}
          | {:notification, String.t(), term}
          | {:response, id, map}
          | {:invalid, id, integer, String.t()}

  @spec decode(binary) :: message
  def decode(body) do
    case JSON.decode(body) do
      {:ok, message} when is_map(message) ->
        classify(message)

      {:ok, list} when is_list(list) ->
        {:invalid, nil, @invalid_request, "batches are not supported"}

      {:ok, _} ->
        {:invalid, nil, @invalid_request, "a message must be an object"}

      {:error, reason} ->
        {:invalid, nil, @parse_error, "invalid JSON: #{inspect(reason)}"}
    end
  end

  defp classify(%{"jsonrpc" => "2.0", "method" => method} = message) when is_binary(method) do
    case Map.fetch(message, "id") do
      {:ok, id} when is_integer(id) or is_binary(id) -> {:request, id, method, message["params"]}
      {:ok, id} -> {:invalid, nil, @invalid_request, "invalid id #{inspect(id)}"}
      :error -> {:notification, method, message["params"]}
    end
  end

  defp classify(%{"jsonrpc" => "2.0", "id" => id} = message)
       when is_map_key(message, "result") or is_map_key(message, "error"),
       do: {:response, id, message}

  defp classify(message) do
    id = message["id"]

    {:invalid, if(is_integer(id) or is_binary(id), do: id), @invalid_request,
     "not a JSON-RPC 2.0 request or notification"}
  end

  @spec result(id, term) :: map
  def result(id, result), do: %{jsonrpc: "2.0", id: id, result: result}

  @spec error(id, integer, String.t()) :: map
  def error(id, code, message),
    do: %{jsonrpc: "2.0", id: id, error: %{code: code, message: message}}

  @spec notification(String.t(), term) :: map
  def notification(method, params), do: %{jsonrpc: "2.0", method: method, params: params}

  @spec encode(map) :: iodata
  def encode(message), do: JSON.encode_to_iodata!(message)
end
