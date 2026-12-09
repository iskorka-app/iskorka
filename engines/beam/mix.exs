defmodule BeamRunner.MixProject do
  use Mix.Project

  def project do
    [
      app: :beam_runner,
      version: "0.1.0",
      elixir: "~> 1.20",
      elixirc_paths: elixirc_paths(Mix.env()),
      erlc_paths: gleam_erlang_paths(),
      start_permanent: Mix.env() == :prod,
      deps: deps()
    ]
  end

  def application do
    [
      extra_applications: [:logger]
    ]
  end

  defp elixirc_paths(:test), do: ["lib", "test/support"]
  defp elixirc_paths(_), do: ["lib"]

  # Gleam on the BEAM: the Erlang of Gleam's stdlib, gleam_erlang
  # and gleam_otp, built with the runner on the user's OTP, as `.beam` built
  # on one OTP may not load on another. The app says where its copy is; in
  # the repository it is the vendored one.
  #
  # Mix finds the files with Path.wildcard, where a backslash escapes: the
  # Windows path the app passes is written with forward slashes first.
  defp gleam_erlang_paths do
    folder =
      case System.get_env("BEAM_RUNNER_GLEAM_ERL") do
        nil -> Path.expand("../../packages/engine-gleam/vendor/erlang/erl", __DIR__)
        given -> given |> forward_slashes() |> Path.expand()
      end

    if File.dir?(folder), do: [folder], else: []
  end

  defp forward_slashes(path) do
    case :os.type() do
      {:win32, _} -> String.replace(path, "\\", "/")
      _ -> path
    end
  end

  defp deps do
    []
  end
end
