defmodule BeamRunner.JsonRpcTest do
  use ExUnit.Case, async: true

  alias BeamRunner.JsonRpc

  test "should tell requests, notifications and responses apart" do
    assert JsonRpc.decode(~s({"jsonrpc":"2.0","id":1,"method":"initialize","params":{"a":1}})) ==
             {:request, 1, "initialize", %{"a" => 1}}

    assert JsonRpc.decode(~s({"jsonrpc":"2.0","method":"$/cancelRequest","params":{"id":1}})) ==
             {:notification, "$/cancelRequest", %{"id" => 1}}

    assert {:response, 7, _} = JsonRpc.decode(~s({"jsonrpc":"2.0","id":7,"result":null}))
  end

  test "should answer invalid JSON with a parse error and no id" do
    assert {:invalid, nil, -32700, _} = JsonRpc.decode("{oops")
  end

  test "should answer a message that is not JSON-RPC 2.0 with an invalid request, keeping its id" do
    assert {:invalid, 3, -32600, _} = JsonRpc.decode(~s({"id":3,"method":"initialize"}))
    assert {:invalid, 4, -32600, _} = JsonRpc.decode(~s({"jsonrpc":"2.0","id":4,"method":42}))
    assert {:invalid, nil, -32600, _} = JsonRpc.decode(~s({"jsonrpc":"2.0","id":{},"method":"x"}))
    assert {:invalid, nil, -32600, _} = JsonRpc.decode("[]")
  end

  # On Windows a raw line break in a frame body would be rewritten on the way
  # and break Content-Length: the encoder must stay compact.
  test "should encode a multiline value without a raw line break" do
    encoded = IO.iodata_to_binary(JsonRpc.encode(JsonRpc.result(1, %{code: "a\r\nb\nc"})))
    refute encoded =~ "\n"
    refute encoded =~ "\r"
    assert JSON.decode!(encoded)["result"]["code"] == "a\r\nb\nc"
  end

  test "should encode a response and an error" do
    assert JSON.decode!(IO.iodata_to_binary(JsonRpc.encode(JsonRpc.result(1, %{ok: true})))) ==
             %{"jsonrpc" => "2.0", "id" => 1, "result" => %{"ok" => true}}

    assert JSON.decode!(IO.iodata_to_binary(JsonRpc.encode(JsonRpc.error(nil, -32700, "bad")))) ==
             %{
               "jsonrpc" => "2.0",
               "id" => nil,
               "error" => %{"code" => -32700, "message" => "bad"}
             }
  end
end
