defmodule BeamRunner.ProtocolFd1Test do
  # The fd 1 channel on every platform: the fallback for hosts that cannot
  # hand over fd 3, and what the host uses on Windows. The protocol is on
  # stdout, with `user` moved off it.
  use ExUnit.Case, async: true

  alias BeamRunner.Test.Session

  test "should speak the protocol on stdout with --protocol-fd 1 and exit when stdin closes" do
    session = Session.start(protocol_fd: 1)

    assert {:ok, %{"protocolVersion" => "0.4"}} =
             Session.request(session, "initialize", %{protocolVersion: "0.4"})

    Session.close(session)
  end
end
