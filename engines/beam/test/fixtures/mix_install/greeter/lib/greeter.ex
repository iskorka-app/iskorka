defmodule Greeter do
  @moduledoc "A package for `Mix.install` tests: a function and a running application."

  def hello(name), do: "hello, #{name}"

  @doc "How many greetings the application's process has counted."
  def count, do: Agent.get_and_update(Greeter.Counter, &{&1 + 1, &1 + 1})
end

defmodule Greeter.Application do
  @moduledoc false
  use Application

  @impl true
  def start(_type, _args), do: Agent.start_link(fn -> 0 end, name: Greeter.Counter)
end
