defmodule Mix.Tasks.BeamRunner.CheckLicenses do
  @shortdoc "Checks Hex dependency licenses against scripts/license-policy.json"

  @moduledoc """
  Task: check that the runner's Hex dependencies keep an MIT release possible.

  Created: 2026-11-24. Status: active.

  Purpose: the CI gate for Hex dependencies, the counterpart of
  `scripts/check-licenses.mjs` (which sees only pnpm packages). Rules are in
  `BeamRunner.Licenses`.

  When to use: in CI on every change to `engines/beam`, and before adding a
  dependency. Run it in the prod environment, so `only: [:dev, :test]`
  dependencies are left out: `MIX_ENV=prod mix beam_runner.check_licenses`.
  Dev-only dependencies are not checked yet: there are none; add the soft dev
  check of the policy (`dev.denyPatterns`) with the first one.

  Inputs: the dependencies of the current environment (`Mix.Project.deps_paths/0`,
  fetched), the policy (`--policy PATH`, default `../../scripts/license-policy.json`).
  Outputs: JSON log lines with a timestamp; exit status 1 on a violation.
  Side effects: none, reads files only. Safe to rerun.

  Usage:
      MIX_ENV=prod mix beam_runner.check_licenses
      mix beam_runner.check_licenses --policy ../../scripts/license-policy.json

  Related: `scripts/check-licenses.mjs`, `scripts/license-policy.json`,
  `.github/workflows/beam.yml`.
  """

  use Mix.Task

  alias BeamRunner.Licenses

  @impl Mix.Task
  def run(args) do
    {opts, _} = OptionParser.parse!(args, strict: [policy: :string])
    policy_path = Path.expand(opts[:policy] || "../../scripts/license-policy.json", File.cwd!())
    log(:info, "task_started", %{env: Mix.env(), policy: policy_path})

    packages = for {name, path} <- Mix.Project.deps_paths(), do: Licenses.package(name, path)
    violations = Licenses.violations(packages, Licenses.read_policy(policy_path))
    for violation <- violations, do: log(:error, "license_violation", violation)

    log(if(violations == [], do: :info, else: :error), "task_finished", %{
      status: if(violations == [], do: "completed", else: "failed"),
      dependencies: length(packages),
      violations: length(violations)
    })

    if violations != [],
      do: Mix.raise("#{length(violations)} dependencies are not allowed by #{policy_path}")
  end

  defp log(level, event, data) do
    line =
      JSON.encode!(
        Map.merge(
          %{ts: DateTime.to_iso8601(DateTime.utc_now()), level: level, event: event},
          data
        )
      )

    if level == :error, do: Mix.shell().error(line), else: Mix.shell().info(line)
  end
end
