defmodule BeamRunner.MixInstallContractTest do
  # `Mix.install` in tab code, against real runner VMs. Each test has its own
  # Mix home and install folder, so every first install really installs.
  # The packages are path packages under test/fixtures/mix_install: no
  # network, except for the one test tagged :network.
  use ExUnit.Case, async: true

  alias BeamRunner.Test.Session

  @moduletag :tmp_dir

  @install_timeout 120_000
  @greeter Path.expand("../fixtures/mix_install/greeter", __DIR__)
  @parting Path.expand("../fixtures/mix_install/parting", __DIR__)
  @rerun_in_fresh_vm 4

  defp session(dir, env \\ []) do
    Session.start(
      env:
        [
          {"MIX_HOME", Path.join(dir, "mix-home")},
          {"HEX_HOME", Path.join(dir, "hex-home")},
          {"MIX_INSTALL_DIR", Path.join(dir, "installs")}
        ] ++ env
    )
  end

  defp run(session, code),
    do:
      Session.run(
        session,
        "mix-#{System.unique_integer([:positive])}",
        code,
        %{},
        @install_timeout
      )

  defp install_greeter, do: "Mix.install([{:greeter, path: #{inspect(@greeter)}}])"

  defp texts(run, line) do
    for %{"source" => "console", "line" => ^line, "args" => args} <- run.entries,
        %{"kind" => "string", "value" => text} <- args,
        do: text
  end

  defp value(run, line) do
    for(%{"line" => ^line, "value" => %{"value" => value}} <- run.entries, do: value)
  end

  test "should install a package and show what Mix printed on the line of the call", %{
    tmp_dir: dir
  } do
    session = session(dir)
    run = run(session, install_greeter() <> "\nGreeter.hello(\"you\")")

    assert {:ok, %{"status" => "completed"}} = run.result
    assert "Generated greeter app" in texts(run, 1)
    assert value(run, 2) == ["hello, you"]
    # The call itself is setup, like `import`: its output is the entry, not `:ok`.
    refute Enum.any?(run.entries, &(&1["source"] == "auto-log" and &1["line"] == 1))
  end

  test "should keep the package and its application across runs without installing again", %{
    tmp_dir: dir
  } do
    session = session(dir)
    first = run(session, install_greeter() <> "\nGreeter.count()")
    assert value(first, 2) == ["1"]

    second = run(session, install_greeter() <> "\nGreeter.count()")
    assert {:ok, %{"status" => "completed"}} = second.result
    assert texts(second, 1) == []
    assert value(second, 2) == ["2"]
  end

  test "should answer Mix's questions itself: stdin is the protocol channel", %{tmp_dir: dir} do
    session = session(dir)
    run = run(session, install_greeter() <> "\nMix.shell().yes?(\"Shall I install Hex?\")")

    assert value(run, 2) == [true]
  end

  test "should show Mix's errors as entries at level error", %{
    tmp_dir: dir
  } do
    session = session(dir)
    run = run(session, install_greeter() <> "\nMix.shell().error(\"it broke\")")

    # Outside an install Mix's output has no line: Mix does not say where it was called from.
    assert [%{"level" => "error", "args" => [%{"value" => "it broke"}]}] =
             for(%{"line" => nil, "source" => "console"} = entry <- run.entries, do: entry)
  end

  test "should let two VMs install the same packages at the same time", %{tmp_dir: dir} do
    sessions = [session(dir), session(dir)]

    runs =
      sessions
      |> Enum.map(
        &Task.async(fn -> run(&1, install_greeter() <> "\nGreeter.hello(\"both\")") end)
      )
      |> Task.await_many(@install_timeout)

    for run <- runs do
      assert {:ok, %{"status" => "completed"}} = run.result
      assert value(run, 2) == ["hello, both"]
    end
  end

  describe "other packages than the VM has" do
    defp installed_greeter(dir) do
      session = session(dir)
      assert {:ok, %{"status" => "completed"}} = run(session, install_greeter()).result
      session
    end

    defp start_run(session, code) do
      id = Session.start_request(session, "run", %{runId: "other", code: code})
      {id, Session.exit_status(session, @install_timeout)}
    end

    test "should ask for a fresh VM before the run makes any output", %{tmp_dir: dir} do
      session = installed_greeter(dir)

      code = "IO.puts(\"before\")\nMix.install([{:parting, path: #{inspect(@parting)}}])"
      assert {_id, @rerun_in_fresh_vm} = start_run(session, code)
      assert Session.take_run(session, "other").entries == []
    end

    test "should ask for a fresh VM for packages made at run time too", %{tmp_dir: dir} do
      session = installed_greeter(dir)

      code = "deps = [{:parting, path: #{inspect(@parting)}}]\nMix.install(deps)"
      assert {_id, @rerun_in_fresh_vm} = start_run(session, code)
    end

    test "should ask for a fresh VM when only the options differ", %{tmp_dir: dir} do
      session = installed_greeter(dir)

      code = "Mix.install([{:greeter, path: #{inspect(@greeter)}}], verbose: true)"
      assert {_id, @rerun_in_fresh_vm} = start_run(session, code)
    end
  end

  @tag :network
  test "should install a package from hex.pm, Hex included", %{tmp_dir: dir} do
    session = session(dir)
    run = run(session, "Mix.install([{:jason, \"~> 1.4\"}])\nJason.encode!(%{a: 1})")

    assert {:ok, %{"status" => "completed"}} = run.result
    assert value(run, 2) == [~s({"a":1})]
  end
end
