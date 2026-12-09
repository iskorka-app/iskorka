defmodule BeamRunner.ProtocolContractTest do
  # The contract seen by any client: drives a runner VM over its stdin and
  # protocol fd, as `packages/engine-js/test/engine-host.test.ts` drives the
  # JS engine. Starts real VMs through `sh` (see BeamRunner.Test.Session).
  use ExUnit.Case, async: true

  alias BeamRunner.Test.Session

  defp initialize(session), do: Session.request(session, "initialize", %{protocolVersion: "0.4"})

  test "should describe the engine on initialize" do
    session = Session.start()
    assert {:ok, result} = initialize(session)

    assert %{
             "protocolVersion" => "0.4",
             "engine" => %{"id" => "elixir", "version" => version},
             "capabilities" => %{
               "languages" => ["elixir"],
               "environments" => ["beam"],
               "magicComments" => %{"line" => "#?"} = magic,
               "logpoints" => true,
               "loopGuard" => false,
               "lazyValues" => true
             }
           } = result

    assert version =~ "Elixir #{System.version()}"
    # Elixir has no comment inside an expression; 0.4 lets the engine say so.
    refute Map.has_key?(magic, "inline")
  end

  test "should answer initialize soon after start" do
    session = Session.start()
    assert {:ok, _} = initialize(session)
    ms = Session.age_ms(session)
    IO.puts("[start] spawn → initialize answered: #{Float.round(ms, 1)} ms")

    # Measured ~137 ms locally; this bound only catches regressions on a loaded CI runner.
    assert ms < 3_000
  end

  test "should answer an unknown method with method not found" do
    session = Session.start()

    assert {:error, %{"code" => -32601, "message" => "unknown method nope"}} =
             Session.request(session, "nope")
  end

  test "should reject initialize without a protocol version" do
    session = Session.start()
    assert {:error, %{"code" => -32602}} = Session.request(session, "initialize", %{})
  end

  test "should count Content-Length in UTF-8 bytes both ways" do
    session = Session.start()

    assert {:error, %{"message" => "unknown method привет/😀"}} =
             Session.request(session, "привет/😀")
  end

  test "should answer invalid JSON with a parse error without an id" do
    session = Session.start()
    Session.send_raw(session, "Content-Length: 5\r\n\r\n{oops")
    assert %{"id" => nil, "error" => %{"code" => -32700}} = Session.next_message(session)
  end

  test "should answer two requests that arrive in one write" do
    session = Session.start()
    request = fn id, method -> Session.frame(%{jsonrpc: "2.0", id: 100 + id, method: method}) end
    Session.send_raw(session, request.(1, "first") <> request.(2, "second"))

    assert [
             %{"id" => 101, "error" => %{"message" => "unknown method first"}},
             %{"id" => 102, "error" => %{"message" => "unknown method second"}}
           ] =
             [Session.next_message(session), Session.next_message(session)]
  end

  test "should take a request that arrives in pieces" do
    session = Session.start()

    bytes =
      Session.frame(%{
        jsonrpc: "2.0",
        id: 7,
        method: "initialize",
        params: %{protocolVersion: "0.4"}
      })

    for <<chunk::binary-size(3) <- bytes>> do
      Session.send_raw(session, chunk)
      Process.sleep(1)
    end

    rest =
      binary_part(bytes, byte_size(bytes) - rem(byte_size(bytes), 3), rem(byte_size(bytes), 3))

    Session.send_raw(session, rest)
    assert %{"id" => 7, "result" => %{"protocolVersion" => "0.4"}} = Session.next_message(session)
  end

  test "should skip a broken frame header and go on serving" do
    session = Session.start()
    Session.send_raw(session, "Content-Length: many\r\n\r\n{}\r\n")
    assert {:ok, _} = initialize(session)
    assert [%{"id" => nil, "error" => %{"code" => -32700}}] = Session.unsolicited(session)
  end

  test "should send nothing back for notifications" do
    session = Session.start()
    Session.notify(session, "$/cancelRequest", %{id: 1})
    Session.notify(session, "unknown/notification", %{})
    assert {:ok, _} = initialize(session)
    assert Session.unsolicited(session) == []
  end

  test "should exit when its stdin closes, so a dead host leaves no VM behind" do
    session = Session.start()
    assert {:ok, _} = initialize(session)
    ms = Session.close(session)
    IO.puts("[exit] stdin closed → VM gone: #{Float.round(ms, 1)} ms")
  end
end
