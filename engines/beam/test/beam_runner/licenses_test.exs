defmodule BeamRunner.LicensesTest do
  use ExUnit.Case, async: true

  alias BeamRunner.Licenses

  @fixtures Path.expand("../fixtures/licenses", __DIR__)
  @policy Licenses.read_policy(Path.expand("../../../../scripts/license-policy.json", __DIR__))

  defp package(name), do: Licenses.package(name, Path.join(@fixtures, name))

  test "should read the licenses a Hex package declares" do
    assert package("dual_pkg") == %{name: "dual_pkg", licenses: ["MIT", "Apache-2.0"]}
    assert package("git_dep") == %{name: "git_dep", licenses: nil}
  end

  test "should allow packages whose every license is on the production allowlist" do
    assert Licenses.violations([package("allowed_pkg"), package("dual_pkg")], @policy) == []
  end

  test "should refuse a GPL package and a dependency without Hex metadata" do
    assert [
             %{name: "gpl_pkg", reason: "license is not on the production allowlist"},
             %{name: "git_dep", reason: "no Hex license metadata"}
           ] =
             Licenses.violations([package("gpl_pkg"), package("git_dep")], @policy)
  end

  test "should let a package through with an exception for exactly its license" do
    exception =
      put_in(@policy, ["prod", "exceptions", "hex:gpl_pkg"], %{
        "license" => "GPL-3.0-only",
        "reason" => "test"
      })

    assert Licenses.violations([package("gpl_pkg")], exception) == []

    other_license =
      put_in(@policy, ["prod", "exceptions", "hex:gpl_pkg"], %{
        "license" => "GPL-2.0-only",
        "reason" => "test"
      })

    assert [%{name: "gpl_pkg"}] = Licenses.violations([package("gpl_pkg")], other_license)
  end

  test "should find nothing to refuse in the runner today: it has no dependencies" do
    assert Mix.Project.deps_paths() == %{}
  end
end
