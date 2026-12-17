defmodule BeamRunner.MixShell do
  @moduledoc """
  The `Mix.Shell` of the runner VM (`BeamRunner.Install` sets it).

  - What Mix and Hex print becomes entries of the run: on the line of the
    `Mix.install` call while it installs (`with_line/3`), from any process,
    so a download Hex runs in a task keeps the line; without a line
    otherwise. Errors get level `error`. Both go to the run, not to the
    VM's stdout and stderr. The first of them is a headline, "Installing
    jason, req": a line shows its first entry, and Mix's first line is often
    a path. An install from the cache prints nothing, headline included.
  - Questions are answered here, not on stdin, which is the protocol
    channel: `yes?` says yes (install Hex, install rebar3) and shows the
    question with its answer; `prompt` gets an empty answer.
  """

  @behaviour Mix.Shell

  alias BeamRunner.Probe

  @line_key {__MODULE__, :line}
  @headline_key {__MODULE__, :headline}

  @doc "Runs `call` with Mix's output going to `line`, `headline` first."
  def with_line(line, headline, call) do
    :persistent_term.put(@line_key, line)
    :persistent_term.put(@headline_key, headline)

    try do
      call.()
    after
      :persistent_term.erase(@line_key)
      :persistent_term.erase(@headline_key)
    end
  end

  @impl true
  def print_app do
    if name = Mix.Shell.printable_app_name(), do: write(:stdio, "==> #{name}")
    :ok
  end

  @impl true
  def info(message) do
    print_app()
    write(:stdio, IO.ANSI.format(message, false))
  end

  @impl true
  def error(message) do
    print_app()
    write(:stderr, IO.ANSI.format(message, false))
  end

  @impl true
  def prompt(message) do
    info(message)
    ""
  end

  @impl true
  def yes?(message, _options \\ []) do
    info([message, " yes"])
    true
  end

  @impl true
  def cmd(command, opts \\ []) do
    print_app? = Keyword.get(opts, :print_app, true)

    Mix.Shell.cmd(command, opts, fn data ->
      if print_app?, do: print_app()
      write(:stdio, String.replace_suffix(data, "\n", ""))
    end)
  end

  defp write(device, text) do
    line = :persistent_term.get(@line_key, nil)

    case :persistent_term.get(@headline_key, nil) do
      nil ->
        :ok

      headline ->
        :persistent_term.erase(@headline_key)
        Probe.io(line, :stdio, &IO.puts(&1, headline))
    end

    Probe.io(line, device, &IO.puts(&1, text))
  end
end
