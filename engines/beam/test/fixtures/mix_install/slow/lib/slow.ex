defmodule Slow do
  @moduledoc "A package for `Mix.install` tests that takes a while to build: runs come while it installs."

  # Compiling this module takes a while; the value is only there to be used.
  @built_after Process.sleep(1_500)

  def hi, do: "hi after #{inspect(@built_after)}"
end
