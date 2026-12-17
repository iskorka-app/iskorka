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
  @slow Path.expand("../fixtures/mix_install/slow", __DIR__)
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
    # The line shows its first entry: what is being installed, not Mix's first line.
    assert [~s(Installing greeter) | mix_lines] = texts(run, 1)
    assert "Generated greeter app" in mix_lines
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

    test "should fail a run that itself installs twice with other packages, as Elixir does", %{
      tmp_dir: dir
    } do
      code =
        install_greeter() <> "\nMix.install([{:parting, path: #{inspect(@parting)}}])"

      run = run(session(dir), code)

      assert [%{"line" => 2, "name" => "Mix.Error", "message" => message}] = run.errors
      assert message =~ "can only be called with the same dependencies"
    end

    test "should ask for a fresh VM when only the options differ", %{tmp_dir: dir} do
      session = installed_greeter(dir)

      code = "Mix.install([{:greeter, path: #{inspect(@greeter)}}], verbose: true)"
      assert {_id, @rerun_in_fresh_vm} = start_run(session, code)
    end
  end

  describe "runs that come while a run installs" do
    defp install_slow, do: "Mix.install([{:slow, path: #{inspect(@slow)}}])"

    defp start(session, run_id, code),
      do: Session.start_request(session, "run", %{runId: run_id, code: code})

    defp answer(session, id), do: Session.await(session, id, @install_timeout)

    # Mix has printed its first line: the install is going, and slow's build
    # keeps it going for 1.5 s more.
    defp installing(session, run_id),
      do: :ok = Session.await_notification(session, run_id, "run/entries", @install_timeout)

    test "should wait for the install, then run the latest, the install not made again", %{
      tmp_dir: dir
    } do
      session = session(dir)
      installing = start(session, "installing", install_slow())
      installing(session, "installing")
      waiting = start(session, "waiting", install_slow() <> "\n1")
      latest = start(session, "latest", install_slow() <> "\nSlow.hi()")

      assert {:ok, %{"status" => "superseded"}} = answer(session, installing)
      assert {:ok, %{"status" => "superseded"}} = answer(session, waiting)
      assert {:ok, %{"status" => "completed"}} = answer(session, latest)
      :ok = Session.await_notification(session, "latest", "run/diagnostics", @install_timeout)

      installed = Session.take_run(session, "installing")
      assert "Generated slow app" in texts(installed, 1)
      latest = Session.take_run(session, "latest")
      assert texts(latest, 1) == []
      assert value(latest, 2) == ["hi after :ok"]
    end

    test "should stop an install on Stop, ask for a fresh VM, and finish the install there", %{
      tmp_dir: dir
    } do
      session = session(dir)
      installing = start(session, "installing", install_slow())
      installing(session, "installing")
      :ok = Session.notify(session, "$/cancelRequest", %{id: installing})
      assert {:ok, %{"status" => "stopped"}} = answer(session, installing)
      # Mix is left half way: its project stack, the working directory.
      assert Session.exit_status(session) == BeamRunner.Runs.restart_exit_status()

      started = System.monotonic_time(:millisecond)
      run = run(session(dir), install_slow() <> "\nSlow.hi()")
      assert {:ok, %{"status" => "completed"}} = run.result
      assert value(run, 2) == ["hi after :ok"]
      # The killed run's lock was let go: the fresh VM did not wait for it to go stale.
      assert System.monotonic_time(:millisecond) - started < 8_000
    end
  end

  describe "errors" do
    test "should fail on the line of the call with Mix's message and no stack of Mix", %{
      tmp_dir: dir
    } do
      run =
        run(
          session(dir),
          "IO.puts(\"before\")\nMix.install([{:nope, path: \"/no/such/folder\"}])"
        )

      assert {:ok, %{"status" => "failed"}} = run.result

      assert [
               %{
                 "name" => "Mix.Error",
                 "line" => 2,
                 "message" => "Can't continue due to errors on dependencies",
                 "stack" => stack
               }
             ] = run.errors

      # One frame, the call: "(mix 1.20.5) tab.exs:2: Mix.install/1", none of Mix's own files.
      assert [frame] = String.split(stack, "\n", trim: true)
      assert frame =~ "tab.exs:2: Mix.install/1"
      # What Mix printed before it raised says which dependency.
      assert Enum.any?(texts(run, 2), &(&1 =~ "the dependency is not available"))
    end

    test "should say where a proxy goes when hex.pm cannot be reached", %{tmp_dir: dir} do
      unreachable = "http://127.0.0.1:1"

      proxies =
        for name <- ~w(HTTP_PROXY HTTPS_PROXY http_proxy https_proxy), do: {name, unreachable}

      run = run(session(dir, proxies), "Mix.install([{:jason, \"~> 1.4\"}])")

      assert [%{"line" => 1, "message" => message}] = run.errors
      assert message =~ "econnrefused"
      assert message =~ "A proxy goes in Environment variables, as HTTPS_PROXY"
    end

    test "should reinstall with force: true", %{tmp_dir: dir} do
      assert {:ok, %{"status" => "completed"}} = run(session(dir), install_greeter()).result

      forced =
        run(session(dir), "Mix.install([{:greeter, path: #{inspect(@greeter)}}], force: true)")

      assert "Generated greeter app" in texts(forced, 1)
    end

    @tag :network
    test "should say a package does not exist without the proxy hint", %{tmp_dir: dir} do
      run = run(session(dir), "Mix.install([{:no_such_package_for_iskorka_tests, \"~> 1.0\"}])")

      assert [%{"line" => 1, "message" => message}] = run.errors
      assert message =~ "No package with name no_such_package_for_iskorka_tests"
      refute message =~ "HTTPS_PROXY"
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
