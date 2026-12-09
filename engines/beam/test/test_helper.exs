# Perf tests start their own VMs and take a while: run them with
# `mix test --only perf`.
ExUnit.start(exclude: [:perf])
