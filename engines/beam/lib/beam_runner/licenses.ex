defmodule BeamRunner.Licenses do
  @moduledoc """
  License gate for Hex dependencies (`mix beam_runner.check_licenses`).
  `scripts/check-licenses.mjs` sees only pnpm packages, so the runner checks
  its own dependencies against the same policy, `scripts/license-policy.json`:
  every production dependency must be on `prod.allow`, or have an exception
  in `prod.exceptions` under the name `hex:<package>` with the same license.

  A Hex package lists its licenses as SPDX ids. Each one must be allowed:
  compound expressions (`A OR B`) are not parsed and need an exception, which
  is stricter than needed but never lets a wrong license through. A dependency
  without Hex metadata (git or path) needs an exception too.
  """

  @type package :: %{name: String.t(), licenses: [String.t()] | nil}

  @spec read_policy(Path.t()) :: map
  def read_policy(path), do: path |> File.read!() |> JSON.decode!()

  @doc "Name and licenses of the dependency in `path`, from its `hex_metadata.config`."
  @spec package(atom | String.t(), Path.t()) :: package
  def package(name, path) do
    licenses =
      case :file.consult(Path.join(path, "hex_metadata.config")) do
        {:ok, terms} -> terms |> List.keyfind("licenses", 0, {"licenses", nil}) |> elem(1)
        {:error, _} -> nil
      end

    %{name: to_string(name), licenses: licenses}
  end

  @spec violations([package], map) :: [map]
  def violations(packages, %{"prod" => %{"allow" => allow, "exceptions" => exceptions}}) do
    allowed = MapSet.new(allow)

    for package <- packages,
        reason = reason(package, allowed, exceptions["hex:#{package.name}"]),
        do: Map.put(package, :reason, reason)
  end

  defp reason(%{licenses: licenses}, allowed, exception) do
    cond do
      exception != nil and [exception["license"]] == licenses -> nil
      licenses in [nil, []] -> "no Hex license metadata"
      Enum.all?(licenses, &MapSet.member?(allowed, &1)) -> nil
      true -> "license is not on the production allowlist"
    end
  end
end
