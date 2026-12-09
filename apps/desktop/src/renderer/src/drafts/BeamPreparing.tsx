import { useEffect, useState } from 'react';

import type { BeamStatus } from '../../../shared/beam.ts';

/** What an Elixir tab waits for, in a line; null once Elixir is ready or found missing (the run says why then). */
function waitingText(status: BeamStatus): string | null {
  if (status.state === 'searching') return 'Looking for Elixir…';
  if (status.state === 'building') return `Building the Elixir runner with Elixir ${status.toolchain.elixirVersion}: once per Elixir version…`;
  return null;
}

// The first Elixir tab waits for the app to find Elixir and compile the
// runner; this says so instead of a blank pane.
export function BeamPreparing() {
  const [status, setStatus] = useState<BeamStatus>({ state: 'unknown' });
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
  const text = waitingText(status);
  return text ? (
    <div className="output-banner" role="status" data-testid="beam-preparing">
      {text}
    </div>
  ) : null;
}
