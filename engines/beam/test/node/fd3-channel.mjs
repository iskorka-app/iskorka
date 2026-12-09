#!/usr/bin/env node

/**
 * Script: Check the BEAM runner's protocol channel the way the desktop host will open it.
 *
 * Created: 2026-11-24
 * Last updated: 2026-11-24 (the runner answers protocol 0.4)
 * Status: active
 *
 * Purpose:
 *   Start the runner with Node's child_process.spawn and four stdio pipes,
 *   send `initialize`, a request with line breaks in its params and a `run`
 *   on stdin, read the answers from the protocol fd, close stdin and check
 *   that the VM exits.
 *
 * Context:
 *   The runner answers on fd 3, so nothing the VM prints to stdout can
 *   break the channel. Whether ERTS takes fd 3 from Node
 *   on Windows is unknown: libuv passes extra pipes through the MSVC CRT.
 *
 * Why this exists:
 *   The ExUnit contract tests cannot hand the runner fd 3 (an Erlang port has
 *   no extra fds) and go through `sh`, which proves nothing for Windows.
 *
 * When to use:
 *   In CI (.github/workflows/beam.yml): Linux on every push, Windows on manual
 *   dispatch. Locally after changing how the runner opens its channel.
 *
 * When not to use:
 *   As a protocol test suite: test/beam_runner/protocol_contract_test.exs is that.
 *
 * Inputs:
 *   - argv[2]: a JSON file {"command": ..., "args": [...]} printed by
 *     BeamRunner.Launch.json/1 (erl path and flags). The answer is read from
 *     the fd its `--protocol-fd` names: 3, or 1 for the fallback channel.
 *
 * Outputs:
 *   - JSON log lines on stdout with a timestamp and run id; the runner's raw
 *     stderr is passed through to stderr.
 *   - Exit code 0 if the answer came on fd 3 and the VM exited with 0 after
 *     stdin closed, 1 otherwise.
 *
 * Side effects:
 *   - Starts one runner VM and stops it; kills it on timeout.
 *
 * Safety / Idempotency / Resume:
 *   - Safe to rerun; one short check, nothing to resume.
 *
 * Environment:
 *   - Node 24 (.nvmrc); erl on PATH; the runner compiled (mix compile).
 *
 * Usage:
 *   cd engines/beam
 *   mix run --no-compile --no-start -e 'IO.puts(BeamRunner.Launch.json())' > /tmp/launch.json
 *   node test/node/fd3-channel.mjs /tmp/launch.json
 *
 * Related:
 *   - test/beam_runner/protocol_fd1_test.exs
 *   - .github/workflows/beam.yml
 *
 * Removal/deprecation:
 *   Delete once the desktop host starts the runner in its own tests.
 */

import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';

const TIMEOUT_MS = 15_000;
const runId = `${new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, '').replace('T', '-')}-${randomBytes(3).toString('hex')}`;

function log(level, event, data = {}) {
  const line = JSON.stringify({ ts: new Date().toISOString(), level, event, script: 'fd3-channel.mjs', run_id: runId, ...data });
  if (level === 'error') console.error(line);
  else console.log(line);
}

const { command, args } = JSON.parse(readFileSync(process.argv[2], 'utf8'));
// The fd the runner answers on, from its own command line: 3, or 1 for the fallback channel.
const protocolFd = args.includes('--protocol-fd') ? Number(args[args.indexOf('--protocol-fd') + 1]) : 3;
log('info', 'script_started', { platform: process.platform, node: process.version, protocol_fd: protocolFd, command, args });

// Preflight: does a bare `erl` start, print to stderr and exit under this
// spawn at all? Separates "the VM does not run here" from "the channel does
// not work here".
function preflight() {
  return new Promise((resolve) => {
    const started = performance.now();
    const probe = spawn(command, ['-noinput', '-eval', 'io:format(standard_error, "erl started~n", []), erlang:halt().'], { stdio: ['pipe', 'pipe', 'pipe'] });
    let stderr = '';
    const timeout = setTimeout(() => {
      probe.kill('SIGKILL');
      log('error', 'preflight_finished', { status: 'timeout', stderr });
      resolve();
    }, TIMEOUT_MS);
    probe.stdout.resume();
    probe.stderr.on('data', (chunk) => {
      stderr += chunk.toString('utf8');
    });
    probe.on('error', (error) => {
      clearTimeout(timeout);
      log('error', 'preflight_finished', { status: 'spawn_failed', message: error.message });
      resolve();
    });
    probe.on('exit', (code) => {
      clearTimeout(timeout);
      const ok = code === 0 && stderr.includes('erl started');
      log(ok ? 'info' : 'error', 'preflight_finished', { status: ok ? 'ok' : 'failed', exit_code: code, stderr, duration_ms: Math.round(performance.now() - started) });
      resolve();
    });
  });
}

await preflight();

const startedAt = performance.now();
const child = spawn(command, args, { stdio: ['pipe', 'pipe', 'pipe', 'pipe'] });
const raw = { stdout: 0, stderr: 0 };
let answered = false;
let closedAt = 0;

function finish(status, data = {}) {
  clearTimeout(timer);
  const level = status === 'completed' ? 'info' : 'error';
  log(level, 'script_finished', { status, duration_ms: Math.round(performance.now() - startedAt), raw_stdout_bytes: raw.stdout, raw_stderr_bytes: raw.stderr, ...data });
  if (status !== 'completed' && child.exitCode === null) child.kill('SIGKILL');
  process.exit(status === 'completed' ? 0 : 1);
}

const timer = setTimeout(() => finish('failed', { reason: `no answer and exit within ${TIMEOUT_MS} ms`, received: buffer.toString('latin1', 0, 200) }), TIMEOUT_MS);

// The host must always drain the raw streams, or the VM blocks once a pipe buffer fills.
if (protocolFd !== 1) {
  child.stdout.on('data', (chunk) => {
    raw.stdout += chunk.length;
  });
}
child.stderr.on('data', (chunk) => {
  raw.stderr += chunk.length;
  process.stderr.write(chunk);
});
child.on('error', (error) => finish('failed', { reason: `spawn failed: ${error.message}` }));
child.on('exit', (code, signal) => {
  if (!answered) finish('failed', { reason: `the runner exited before answering on fd ${protocolFd}`, exit_code: code, signal });
  else finish(code === 0 ? 'completed' : 'failed', { exit_code: code, signal, exit_after_stdin_closed_ms: Math.round(performance.now() - closedAt) });
});

// Declared before the timer can fire. The blank line may come as \r\n\r\n or
// with line ends changed on the way (Windows turns \r\n into \n on the
// runner's stdin); the exact header bytes are logged to see what arrives here.
let buffer = Buffer.alloc(0);

// On Windows the runner's stdin rewrites \r\n into \n per read, so a header
// split across writes could lose bytes: headers there use \n only (the rule
// in BeamRunner.Frame). Bodies are compact JSON, with no raw line breaks.
const HEADER_END = process.platform === 'win32' ? '\n\n' : '\r\n\r\n';

function send(id, method, params) {
  const body = JSON.stringify({ jsonrpc: '2.0', id, method, params });
  child.stdin.write(`Content-Length: ${Buffer.byteLength(body)}${HEADER_END}${body}`);
}

// Two requests: `initialize`, then one whose params hold line breaks and
// Cyrillic, to check that a body keeps its byte length on the way in and out
// (on Windows the runner's stdin rewrites raw \r\n; JSON escapes them).
function onMessage(message, headerBytes) {
  if (message.id === 1) {
    if (message.result?.protocolVersion !== '0.4') finish('failed', { reason: 'unexpected answer to initialize', message });
    log('info', 'initialize_answered', { spawn_to_answer_ms: Math.round(performance.now() - startedAt), header_bytes: headerBytes, engine: message.result.engine });
    send(2, 'echo/многострочный', { code: 'a\r\nb\nc' });
    return;
  }
  if (message.id === 2 && message.error?.message === 'unknown method echo/многострочный') {
    log('info', 'multiline_request_answered', { code: message.error.code });
    send(3, 'run', { runId: 'channel-check', code: '1 + 2' });
    return;
  }
  // A run on this platform: its entry comes before its answer.
  if (message.method === 'run/entries' && message.params?.runId === 'channel-check') {
    runEntries.push(...message.params.entries);
    return;
  }
  if (message.id === 3) {
    const entry = runEntries[0];
    if (message.result?.status !== 'completed' || entry?.line !== 1 || entry?.value?.value !== '3') {
      finish('failed', { reason: 'unexpected run', message, entries: runEntries });
    }
    answered = true;
    log('info', 'run_answered', { status: message.result.status, duration_ms: message.result.durationMs, entries: runEntries.length });
    closedAt = performance.now();
    child.stdin.end();
    return;
  }
  finish('failed', { reason: 'unexpected message', message });
}

const runEntries = [];

child.stdio[protocolFd].on('data', (chunk) => {
  buffer = Buffer.concat([buffer, chunk]);
  while (buffer.length > 0) {
    const blank = /\r*\n\r*\n/.exec(buffer.toString('latin1'));
    if (!blank) return;
    const header = buffer.subarray(0, blank.index).toString('latin1');
    const bodyStart = blank.index + blank[0].length;
    const length = Number(/content-length:\s*(\d+)/i.exec(header)?.[1]);
    if (!Number.isInteger(length)) finish('failed', { reason: `not a frame on fd ${protocolFd}`, received: buffer.toString('latin1', 0, 200) });
    if (buffer.length < bodyStart + length) return;
    const message = JSON.parse(buffer.subarray(bodyStart, bodyStart + length).toString('utf8'));
    buffer = buffer.subarray(bodyStart + length);
    onMessage(message, header + blank[0]);
  }
});

send(1, 'initialize', { protocolVersion: '0.4' });
