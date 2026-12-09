// Electron main process for the utilityProcess smoke test. It forks a utility
// host the way the app will, forwards one run request and prints the report.
import { app, utilityProcess } from 'electron';
import { fileURLToPath } from 'node:url';

const SMOKE_TIMEOUT_MS = 15000;
const REPORT_PREFIX = 'SMOKE_REPORT ';

const request = JSON.parse(process.env.ISKORKA_SMOKE_REQUEST ?? '{}');
// The run host by default; the package store smoke test names its own.
const hostPath = fileURLToPath(new URL(process.env.ISKORKA_SMOKE_HOST ?? './utility-host.mjs', import.meta.url));

// A test that gave up has closed our stdout; writing to it must end the app,
// not raise an uncaught error, which leaves an error dialog behind on screen.
process.stdout.on('error', () => app.exit(1));

let finished = false;
function finish(report, exitCode) {
  if (finished) return;
  finished = true;
  process.stdout.write(`${REPORT_PREFIX}${JSON.stringify(report)}\n`);
  app.exit(exitCode);
}

// Stay out of the Dock and never activate: tests must not disturb the user's desktop.
if (process.platform === 'darwin') app.setActivationPolicy('accessory');
app.dock?.hide();
app.whenReady().then(() => {
  const host = utilityProcess.fork(hostPath, [], { cwd: request.workingDirectory, serviceName: 'iskorka-smoke-host' });
  const timer = setTimeout(() => finish({ status: 'error', name: 'Timeout', message: 'no report from utility host' }, 1), SMOKE_TIMEOUT_MS);
  host.once('message', (report) => {
    clearTimeout(timer);
    host.kill();
    finish(report, 0);
  });
  // A host that fails to load (a syntax error in its sources) never reports.
  host.once('exit', (code) => {
    clearTimeout(timer);
    finish({ status: 'error', name: 'HostExit', message: `utility host exited with code ${code} before reporting` }, 1);
  });
  host.postMessage(request);
});
