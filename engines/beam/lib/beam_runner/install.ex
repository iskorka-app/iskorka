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
    folder. The lock is a folder (made atomically) holding the OS pid of its
    VM, touched every 2 s while held. A lock untouched for 10 s, or held by this VM (a run killed while
    installing), is taken over.
  - **A Hex update** makes Mix exit with `{:shutdown, 0}` after updating, to
    be run again: the call is made once more.
  """

  alias BeamRunner.{MixShell, Runs}

  @lock_name ".beam_runner.lock"
  @lock_touch_ms 2_000
  @lock_stale_ms 10_000
  @lock_poll_ms 100

  @doc "`Mix.install(deps, opts)` called on `line` of the tab."
  def install(line, deps, opts \\ []) do
    apps_before = started_applications()

    try do
      {:ok, _} = Application.ensure_all_started(:mix)
      Mix.shell(MixShell)

      MixShell.with_line(line, fn ->
        with_lock(install_folder(), fn -> install_again_after_update(deps, opts) end)
      end)
    after
      Runs.keep_applications(started_applications() -- apps_before)
    end
  end

  defp install_again_after_update(deps, opts) do
    Mix.install(deps, opts)
  catch
    :exit, {:shutdown, 0} -> Mix.install(deps, opts)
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
    toucher = spawn_link(fn -> touch(lock) end)

    try do
      call.()
    after
      Process.unlink(toucher)
      Process.exit(toucher, :kill)
      File.rm_rf(lock)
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

  defp stale?(lock) do
    case File.stat(lock, time: :posix) do
      {:ok, %{mtime: touched}} -> System.os_time(:second) - touched > div(@lock_stale_ms, 1000)
      {:error, _} -> true
    end
  end

  defp touch(lock) do
    Process.sleep(@lock_touch_ms)
    File.touch(lock)
    touch(lock)
  end

  defp started_applications, do: for({app, _, _} <- Application.started_applications(), do: app)
end
