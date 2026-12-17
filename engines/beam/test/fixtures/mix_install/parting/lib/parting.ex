defmodule Parting do
  @moduledoc "A second package for `Mix.install` tests: installing it after `greeter` changes the packages."

  def bye(name), do: "bye, #{name}"
end
