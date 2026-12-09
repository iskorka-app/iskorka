defmodule BeamRunner.Test.Box do
  @moduledoc """
  A struct with its own `Inspect` loaded from a file, as a dependency's would
  be: `repr` uses it only when nothing inside it is tab code (value_test).
  """
  defstruct [:inside]
end

defimpl Inspect, for: BeamRunner.Test.Box do
  import Inspect.Algebra

  def inspect(box, opts), do: concat(["#Box<", to_doc(box.inside, opts), ">"])
end
