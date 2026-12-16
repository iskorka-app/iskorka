import { useEffect, useState } from 'react';

import { ELIXIR_INSTALL_HINTS } from '../../../shared/beam.ts';
import type { BeamStatus } from '../../../shared/beam.ts';
import type { Settings } from '../../../shared/settings.ts';

interface ElixirSectionProps {
  settings: Settings;
  onChange: (change: Partial<Settings>) => void;
}

/** What the status says, in one line. */
function statusText(status: BeamStatus): string {
  switch (status.state) {
    case 'unknown':
      return 'Not looked for yet: it is found when an Elixir tab first needs it.';
    case 'searching':
      return 'Looking for Elixir…';
    case 'building':
      return `Building the runner with Elixir ${status.toolchain.elixirVersion}…`;
    case 'ready':
      return `Elixir ${status.toolchain.elixirVersion} on Erlang/OTP ${status.toolchain.otpRelease}`;
    case 'missing':
      return status.problem === 'not-found' ? 'Elixir is not installed, or not where the app looks.' : status.detail;
    case 'build-failed':
      return `The runner did not build with Elixir ${status.toolchain.elixirVersion}: ${status.detail}`;
  }
}

// Elixir for Elixir tabs: the user's own
// install, found by the app or pointed at here. The runner is compiled with
// it on first use; what went wrong shows here with the compiler's output.
export function ElixirSection({ settings, onChange }: ElixirSectionProps) {
  const [status, setStatus] = useState<BeamStatus>({ state: 'unknown' });
  const [checking, setChecking] = useState(false);
  useEffect(() => {
    let current = true;
    window.iskorka.beamStatus().then(
      (loaded) => {
        if (current) setStatus(loaded);
      },
      (error: unknown) => console.error('cannot read the Elixir status', error),
    );
    const off = window.iskorka.onBeamStatusChange(setStatus);
    return () => {
      current = false;
      off();
    };
  }, []);
  const check = () => {
    setChecking(true);
    window.iskorka
      .checkBeam()
      .catch((error: unknown) => console.error('cannot check Elixir', error))
      .finally(() => setChecking(false));
  };
  const choose = () => {
    window.iskorka.chooseFolder().then(
      (folder) => {
        if (folder) onChange({ elixirPath: folder });
      },
      (error: unknown) => console.error('cannot choose a folder', error),
    );
  };
  const busy = checking || status.state === 'searching' || status.state === 'building';
  return (
    <>
      <fieldset>
        <legend>Elixir</legend>
        <span data-testid="elixir-status" data-state={status.state}>
          {statusText(status)}
        </span>
        {status.state === 'ready' ? (
          <span className="settings-hint settings-folder" data-testid="elixir-path">
            {status.toolchain.elixir}
          </span>
        ) : null}
        {status.state === 'missing' ? (
          <ul className="settings-hint elixir-install" data-testid="elixir-install">
            {ELIXIR_INSTALL_HINTS.map((hint) => (
              <li key={hint}>{hint}</li>
            ))}
          </ul>
        ) : null}
        {status.state === 'build-failed' && status.output ? (
          <pre className="elixir-output" data-testid="elixir-output">
            {status.output}
          </pre>
        ) : null}
        <div className="settings-row">
          <button type="button" disabled={busy} data-testid="elixir-check" onClick={check}>
            {status.state === 'unknown' ? 'Find Elixir' : 'Check Again'}
          </button>
        </div>
      </fieldset>
      <fieldset>
        <legend>Where it is</legend>
        <span className="settings-folder" data-testid="elixir-folder">
          {settings.elixirPath ?? 'Found by the app: the PATH of the login shell, Homebrew, asdf and mise'}
        </span>
        <div className="settings-row">
          <button type="button" data-testid="elixir-folder-choose" onClick={choose}>
            Choose Folder…
          </button>
          {settings.elixirPath ? (
            <button type="button" data-testid="elixir-folder-reset" onClick={() => onChange({ elixirPath: null })}>
              Find It Automatically
            </button>
          ) : null}
        </div>
        <span className="settings-hint">The folder with the elixir program, such as /opt/homebrew/bin. Elixir 1.18 or newer on Erlang/OTP 27 or newer.</span>
      </fieldset>
    </>
  );
}
