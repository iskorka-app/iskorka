# BEAM runner

Runs tab code on the BEAM (Elixir first) and speaks the engine protocol 0.4
(`docs/protocol/engine-protocol-v0.1.md`).

**Channel.** Requests come on stdin, answers go to fd 3; stdout and stderr
are raw output the host shows as entries without a line. On Windows fd 3
fails with `:ebadf`, so the host uses `--protocol-fd 1` there. The VM halts
when stdin closes, and exits with status 3 when it wants a fresh VM (atom
table nearly full). `BeamRunner.Launch.command/1` builds the command line.
`BEAM_RUNNER_TRACE=1` prints start-up and channel stages on stderr: for
diagnosing a silent runner, not for production (in fd 1 mode they mix with
library output on stderr).

**A run** answers when the top level of the code is done; processes it
started live until the next run and keep sending entries (as Browser runs
in protocol 0.3). Values by line, `#?` comments, logpoints, output with
lines, Stop, lazy values: see the contract tests in `test/beam_runner/`.

```sh
mix test                                     # unit and contract tests (start runner VMs)
mix test --only perf                         # perf: bounds and this platform's baseline
BEAM_PERF_BASELINE=write mix test --only perf  # record this machine's baseline
MIX_ENV=prod mix beam_runner.check_licenses  # Hex licenses against scripts/license-policy.json
mix run --no-start -e 'IO.puts(BeamRunner.Launch.json())' > tmp/launch.json
node test/node/fd3-channel.mjs tmp/launch.json  # the channel as Node opens it
```

Toolchain: `.tool-versions` (Erlang 29.1.2, Elixir 1.20.5). The oldest it supports is Elixir 1.18 on
Erlang/OTP 27 (CI runs both). No Hex dependencies.
