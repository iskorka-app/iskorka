defmodule BeamRunner.RunStartTest do
  # A fresh runner: the first run after start, and the runner's working
  # directory. Each test starts its own VM.
  use ExUnit.Case, async: true

  alias BeamRunner.Test.Session

  @moduletag :tmp_dir

  test "should run the first run soon after start, the compiler warmed up" do
    session = Session.start()
    assert {:ok, _} = Session.request(session, "initialize", %{protocolVersion: "0.4"})
    run = Session.run(session, "first", "[1, 2, 3] |> Enum.map(fn x -> x * 2 end)")
    total_ms = Session.age_ms(session)
    assert {:ok, %{"status" => "completed", "durationMs" => duration}} = run.result

    IO.puts(
      "[first run] spawn → first run answered: #{Float.round(total_ms, 1)} ms; run itself #{duration} ms"
    )

    # An unwarmed first compile costs 80–107 ms. Bound loose for CI.
    assert duration < 80
  end

  test "should resolve relative paths from the runner's working directory", %{tmp_dir: dir} do
    File.write!(Path.join(dir, "data.txt"), "from the tab folder")
    session = Session.start(cwd: dir)
    run = Session.run(session, "cwd", "File.read!(\"data.txt\")")
    assert [%{"value" => %{"kind" => "string", "value" => "from the tab folder"}}] = run.entries
  end
end
