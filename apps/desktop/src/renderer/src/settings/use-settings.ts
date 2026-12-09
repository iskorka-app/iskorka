import { useCallback, useEffect, useRef, useState } from 'react';

import type { Settings } from '../../../shared/settings.ts';

export interface SettingsController {
  /** Null until the stored settings are loaded. */
  settings: Settings | null;
  /** Applies the change at once and saves it; settings change rarely, so there is no debounce. */
  update: (change: Partial<Settings>) => void;
}

export function useSettings(): SettingsController {
  const [settings, setSettings] = useState<Settings | null>(null);
  const settingsRef = useRef<Settings | null>(null);

  useEffect(() => {
    window.iskorka.loadSettings().then(
      (loaded) => {
        settingsRef.current = loaded;
        setSettings(loaded);
      },
      (error: unknown) => console.error('cannot load settings', error),
    );
  }, []);

  const update = useCallback((change: Partial<Settings>) => {
    const current = settingsRef.current;
    if (!current) return;
    const next = { ...current, ...change };
    settingsRef.current = next;
    setSettings(next);
    window.iskorka.saveSettings(next);
  }, []);

  return { settings, update };
}
