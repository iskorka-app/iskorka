import { useCallback, useEffect, useState } from 'react';

import { VARIABLE_NAME_PATTERN } from '../../../shared/environment.ts';
import type { EnvironmentStatus } from '../../../shared/environment.ts';

const HIDDEN_VALUE = '••••••••';

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/** Global environment variables in the settings: names in the open, values only on Show. */
export function EnvironmentSection({ open }: { open: boolean }) {
  const [status, setStatus] = useState<EnvironmentStatus | null>(null);
  const [shown, setShown] = useState<Record<string, string>>({});
  const [name, setName] = useState('');
  const [value, setValue] = useState('');
  const [failure, setFailure] = useState<string | null>(null);

  const apply = useCallback((change: Promise<EnvironmentStatus>) => {
    change.then(
      (next) => {
        setStatus(next);
        setFailure(null);
      },
      (error: unknown) => setFailure(messageOf(error)),
    );
  }, []);

  // Values revealed earlier are hidden again each time the settings open.
  useEffect(() => {
    if (!open) return;
    setShown({});
    apply(window.iskorka.environmentStatus());
  }, [apply, open]);

  const toggleShown = (variable: string): void => {
    if (shown[variable] !== undefined) {
      const { [variable]: _hidden, ...rest } = shown;
      setShown(rest);
      return;
    }
    window.iskorka.revealVariable(variable).then(
      (revealed) => setShown((current) => ({ ...current, [variable]: revealed ?? '' })),
      (error: unknown) => setFailure(messageOf(error)),
    );
  };

  const nameIsValid = VARIABLE_NAME_PATTERN.test(name);
  return (
    <fieldset data-testid="environment">
      <legend>Environment variables</legend>
      {status?.keptAside ? (
        <div className="settings-banner" data-testid="environment-kept-aside">
          The saved variables could not be decrypted, so they are not loaded. Enter them again; the old file stays in
          the app’s data folder as {status.keptAside}.
        </div>
      ) : null}
      {status?.keyringMissing ? (
        <div className="settings-banner" data-testid="environment-keyring-missing">
          No system keyring was found, so values are stored without real encryption.
          <label className="settings-row">
            <input
              type="checkbox"
              checked={status.keepInMemory}
              data-testid="environment-keep-in-memory"
              onChange={(event) => {
                const keepInMemory = event.target.checked;
                // Shown at once; main confirms (or the failure shows) a moment later.
                setStatus({ ...status, keepInMemory });
                apply(window.iskorka.keepEnvironmentInMemory(keepInMemory));
              }}
            />
            Don’t save to disk (keep until the app quits)
          </label>
        </div>
      ) : null}
      {status?.names.map((variable) => (
        <div key={variable} className="settings-row environment-row" data-testid="environment-variable" data-name={variable}>
          <span className="environment-name">{variable}</span>
          <span className="environment-value" data-testid="environment-value">
            {shown[variable] ?? HIDDEN_VALUE}
          </span>
          <button type="button" data-testid="environment-show" onClick={() => toggleShown(variable)}>
            {shown[variable] === undefined ? 'Show' : 'Hide'}
          </button>
          <button type="button" data-testid="environment-remove" onClick={() => apply(window.iskorka.removeVariable(variable))}>
            Remove
          </button>
        </div>
      ))}
      <form
        className="settings-row"
        onSubmit={(event) => {
          event.preventDefault();
          if (!nameIsValid) return;
          apply(window.iskorka.setVariable(name, value));
          setName('');
          setValue('');
        }}
      >
        <input placeholder="NAME" value={name} aria-invalid={name !== '' && !nameIsValid} data-testid="environment-new-name" onChange={(event) => setName(event.target.value)} />
        <input type="password" placeholder="value" value={value} data-testid="environment-new-value" onChange={(event) => setValue(event.target.value)} />
        <button type="submit" disabled={!nameIsValid} data-testid="environment-add">
          Add
        </button>
      </form>
      <span className="settings-hint">Every draft sees them in process.env from its next run. Adding an existing name replaces its value.</span>
      {failure ? (
        <span className="value-failure" data-testid="environment-failure">
          {failure}
        </span>
      ) : null}
    </fieldset>
  );
}
