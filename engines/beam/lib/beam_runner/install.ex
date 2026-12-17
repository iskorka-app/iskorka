defmodule BeamRunner.Install do
  @moduledoc """
  `Mix.install` in tab code: the instrumented code calls `install/3` instead.

  - **Mix** is in the code path of every runner VM but starts on the first
    call, so tabs without packages do not pay for it. Its shell is
    `BeamRunner.MixShell`: what Mix prints goes to the line of the call, and
    it answers Mix's questions (stdin is the protocol channel).
  - **The install stays.** Applications that started during the call (the
    packages', Mix itself) are kept by `BeamRunner.Runs` when it resets the
    VM before the next run, as if they had started with the VM. Their
    modules come from files, which the reset leaves alone. The next run's
    call with the same packages finds them installed and does nothing.
  - **One install at a time** in the install folder, across VMs: two tabs
    opened with the same packages would otherwise build into the same
    folder. The lock is a folder (made atomically) with a file holding the
    OS pid of its VM, touched every 2 s while held. A lock untouched for
    10 s, or held by this VM (a run killed while installing), is taken over.
  - **Other packages** than this VM has installed need a fresh VM: Mix
    installs once per VM. The runner then exits with status 4, which asks
    the host to start a fresh VM and send it the same run. A run whose
    `Mix.install` calls have literal arguments is checked before it runs
    (`before_run/1`), so it has made no output the fresh VM would make again;
    other calls are checked when they are made. A run that itself calls
    `Mix.install` twice with other packages fails, as in Elixir: a fresh VM
    would get to the second call again.
  - **An error** of the install is raised on the line of the call, with a
    stack of that call only: Mix's own frames say nothing about the tab's
    code. What Mix printed before it raised is on the line already. When
    hex.pm cannot be reached, the message says where a proxy goes.
  - **A Hex update** makes Mix exit with `{:shutdown, 0}` after updating, to
    be run again: the call is made once more.
  """

  alias BeamRunner.{Connection, Instrument, MixShell, Runs}

  @rerun_in_fresh_vm_exit_status 4
  @installed_key {__MODULE__, :installed}
  @lock_key {__MODULE__, :lock}
  @same_dependencies "Mix.install/2 can only be called with the same dependencies in the given VM"
  @lock_name ".beam_runner.lock"
  # Errors of reaching hex.pm (httpc's), as opposed to Hex's answers.
  @network_error ~r/failed_connect|econnrefused|nxdomain|ehostunreach|enetunreach|etimedout|:timeout/
  @proxy_hint "Check the network. A proxy goes in Environment variables, as HTTPS_PROXY."

  @lock_touch_ms 2_000
  @lock_stale_ms 10_000
  @lock_poll_ms 100

  @doc "Exit status of a runner that asks the host to send the current run to a fresh VM."
  def rerun_in_fresh_vm_exit_status, do: @rerun_in_fresh_vm_exit_status

  @doc """
  Called with the instrumented code before it runs: asks for a fresh VM if
  a call with literal arguments wants other packages than this VM has.
  """
  def before_run(instrumented) do
    {_, calls} =
      Macro.prewalk(instrumented, [], fn
        {{:., _, [__MODULE__, :install]}, _, [_line | args]} = node, calls ->
          {node, [args | calls]}

        node, calls ->
          {node, calls}
      end)

    for args <- calls, Macro.quoted_literal?(args) do
      {[deps | opts], _} = Code.eval_quoted(args)
      if installed(deps, List.first(opts, [])) == :other, do: rerun_in_fresh_vm()
    end

    :ok
  end

  @doc "`Mix.install(deps, opts)` called on `line` of the tab."
  def install(line, deps, opts \\ []) do
    case installed(deps, opts) do
      :other ->
        rerun_in_fresh_vm()

      # As Elixir does: a fresh VM would get here again.
      :other_in_this_run ->
        reraise Mix.Error.exception(@same_dependencies), [call_frame(line, opts)]

      _ ->
        :ok
    end

    apps_before = started_applications()
    modules_before = in_memory_modules()
    :ok = Runs.install_started()

    try do
      {:ok, _} = Application.ensure_all_started(:mix)
      Mix.shell(MixShell)

      MixShell.with_line(line, headline(deps), fn ->
        with_lock(install_folder(), fn -> install_again_after_update(deps, opts) end)
      end)
    rescue
      error -> reraise with_proxy_hint(error), [call_frame(line, opts)]
    after
      Runs.install_done(
        started_applications() -- apps_before,
        MapSet.difference(in_memory_modules(), modules_before) |> MapSet.to_list()
      )
    end
  end

  defp headline(deps) when is_list(deps),
    do: "Installing " <> Enum.map_join(deps, ", ", &dep_name/1)

  defp headline(_deps), do: "Installing packages"

  defp dep_name(dep) when is_atom(dep), do: Atom.to_string(dep)

  defp dep_name(dep) when is_tuple(dep) and is_atom(elem(dep, 0)),
    do: Atom.to_string(elem(dep, 0))

  defp dep_name(dep), do: inspect(dep)

  defp with_proxy_hint(%Mix.Error{message: message} = error) when is_binary(message) do
    if Regex.match?(@network_error, message),
      do: %{error | message: String.trim_trailing(message) <> "\n\n" <> @proxy_hint},
      else: error
  end

  defp with_proxy_hint(error), do: error

  defp call_frame(line, opts),
    do:
      {Mix, :install, if(opts == [], do: 1, else: 2),
       [file: String.to_charlist(Instrument.file_name()), line: line]}

  @doc """
  After a run was killed while installing: lets go of the lock it held, so
  the fresh VM the runner restarts into does not wait for it.
  """
  def clean_up_killed do
    case :persistent_term.get(@lock_key, nil) do
      nil -> :ok
      lock -> File.rm_rf(lock)
    end

    :persistent_term.erase(@lock_key)
    :ok
  end

  defp install_again_after_update(deps, opts) do
    install_and_remember(deps, opts)
  catch
    :exit, {:shutdown, 0} -> install_and_remember(deps, opts)
  end

  defp install_and_remember(deps, opts) do
    result = Mix.install(deps, opts)
    # The run's collector says which run installed them.
    :persistent_term.put(@installed_key, {deps, opts, Process.group_leader()})
    result
  end

  # :none, :same, :other (installed by an earlier run: a fresh VM can run
  # this one), :other_in_this_run (a fresh VM would get here again).
  defp installed(deps, opts) do
    case :persistent_term.get(@installed_key, nil) do
      nil ->
        :none

      {^deps, ^opts, _run} ->
        :same

      {_deps, _opts, run} ->
        if run == Process.group_leader(), do: :other_in_this_run, else: :other
    end
  end

  # The run stops here: the host sends it to a fresh VM.
  defp rerun_in_fresh_vm do
    Connection.halt(@rerun_in_fresh_vm_exit_status)
    Process.sleep(:infinity)
  end

  # Where Mix.install keeps its projects.
  defp install_folder do
    System.get_env("MIX_INSTALL_DIR") ||
      Path.join(:filename.basedir(:user_cache, "mix"), "installs")
  end

  defp with_lock(folder, call) do
    lock = Path.join(folder, @lock_name)
    File.mkdir_p!(folder)
    acquire(lock, false)
    :persistent_term.put(@lock_key, lock)
    toucher = spawn_link(fn -> touch(lock) end)

    try do
      call.()
    after
      Process.unlink(toucher)
      Process.exit(toucher, :kill)
      File.rm_rf(lock)
      :persistent_term.erase(@lock_key)
    end
  end

  defp acquire(lock, told?) do
    case File.mkdir(lock) do
      :ok ->
        File.write!(Path.join(lock, "pid"), System.pid())

      {:error, :eexist} ->
        if takeover?(lock) do
          File.rm_rf(lock)
          acquire(lock, told?)
        else
          unless told?, do: Mix.shell().info("Waiting for another tab to finish installing…")
          Process.sleep(@lock_poll_ms)
          acquire(lock, true)
        end
    end
  end

  defp takeover?(lock) do
    case File.read(Path.join(lock, "pid")) do
      {:ok, pid} -> pid == System.pid() or stale?(lock)
      {:error, _} -> stale?(lock)
    end
  end

  # The pid file, not the folder: touching a folder may do nothing on Windows.
  # A lock just made has no pid file for a moment: then the folder's time.
  defp stale?(lock) do
    with {:error, _} <- File.stat(Path.join(lock, "pid"), time: :posix),
         {:error, _} <- File.stat(lock, time: :posix) do
      true
    else
      {:ok, %{mtime: touched}} -> System.os_time(:second) - touched > div(@lock_stale_ms, 1000)
    end
  end

  defp touch(lock) do
    Process.sleep(@lock_touch_ms)
    File.touch(Path.join(lock, "pid"))
    touch(lock)
  end

  defp in_memory_modules,
    do: for({module, []} <- :code.all_loaded(), into: MapSet.new(), do: module)

  defp started_applications, do: for({app, _, _} <- Application.started_applications(), do: app)
end
